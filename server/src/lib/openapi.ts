/**
 * OpenAPI 3.1 description of TestForge's own REST API, generated from the live Express routers (so it
 * cannot drift from the code), plus a Postman v2.1 collection built from it. Each operation states the
 * role it needs (viewer / QA engineer / admin) from the same rules the server enforces.
 */
import type { Router } from 'express';
import { requiredPermission } from './security';

interface Layer { route?: { path: string | string[]; methods: Record<string, boolean> } }
const ROLE = { view: 'viewer', run: 'QA engineer (runner)', admin: 'admin' } as const;

const TAGS: [RegExp, string][] = [
  [/^\/api\/auth|^\/api\/me|^\/api\/users/, 'Accounts & access'],
  [/^\/api\/admin/, 'Admin console'],
  [/^\/api\/projects\/\{pid\}\/bdd/, 'Cucumber & validator'],
  [/^\/api\/projects\/\{pid\}\/(testcases|export|documents|testplans)/, 'Test cases'],
  [/^\/api\/projects\/\{pid\}\/(runs|manual-runs|delivery)/, 'Execution'],
  [/^\/api\/projects\/\{pid\}\/(defects|healing|tickets|traceability|reports|flaky)/, 'Quality'],
  [/^\/api\/projects\/\{pid\}\/(backlog|assistant|my-tasks|agents|explore)/, 'Workspace'],
  [/^\/api\/projects/, 'Projects'],
  [/^\/api\/(runs|artifacts)/, 'Runs'],
  [/^\/api\/(agents)/, 'QA agents'],
  [/^\/api\/(devices|appium)/, 'Devices'],
  [/^\/api\/(trackers|workitems|github|chat|integrations|ai)/, 'Integrations'],
  [/^\/api\/(environments|secrets)/, 'Environments & secrets'],
];

const toOpenApiPath = (p: string) => p.replace(/:(\w+)\??/g, '{$1}');
const examplePath = (p: string) => p.replace(/\{pid\}/g, 'default').replace(/\{id\}/g, 'run_000000').replace(/\{(\w+)\}/g, '$1');

export function buildOpenApi(mounts: [string, Router][], info: { version: string; serverUrl?: string }) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [prefix, router] of mounts) {
    for (const layer of (router as unknown as { stack: Layer[] }).stack) {
      if (!layer.route) continue;
      for (const raw of ([] as string[]).concat(layer.route.path)) {
        if (typeof raw !== 'string') continue;
        const full = toOpenApiPath((prefix + raw).replace(/\/+$/, '') || '/');
        for (const m of Object.keys(layer.route.methods).filter((x) => layer.route!.methods[x] && x !== '_all')) {
          const method = m.toLowerCase();
          if ((paths[full] ??= {})[method]) continue;
          const perm = requiredPermission(method.toUpperCase(), examplePath(full));
          const params = [...full.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({ name, in: 'path', required: true, schema: { type: 'string' }, ...(name === 'pid' ? { description: 'Project id' } : {}) }));
          paths[full][method] = {
            tags: [TAGS.find(([re]) => re.test(full))?.[1] ?? 'Platform'],
            summary: `${method.toUpperCase()} ${full.replace(/^\/api/, '')}`,
            description: `Requires the ${ROLE[perm]} role.`,
            'x-required-role': perm,
            ...(params.length ? { parameters: params } : {}),
            ...(['post', 'put', 'patch'].includes(method) ? { requestBody: { required: false, content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } } } : {}),
            responses: {
              200: { description: 'OK', content: { 'application/json': { schema: {} } } },
              400: { description: 'Invalid input', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
              401: { description: 'Not signed in' }, 403: { description: 'Role or project access denied' },
            },
          };
        }
      }
    }
  }
  const sorted = Object.fromEntries(Object.entries(paths).sort(([a], [b]) => a.localeCompare(b)));
  return {
    openapi: '3.1.0',
    info: { title: 'TestForge API', version: info.version, description: 'QA control plane: projects, test cases, Cucumber execution, devices, healing, defects, agents and integrations. Authenticate with a personal API token (Settings › My account) as a Bearer token, or a browser session cookie.' },
    servers: [{ url: info.serverUrl ?? '/' }],
    security: [{ bearer: [] }, { session: [] }],
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer', description: 'Personal API token (tfp_…) or TF_API_TOKEN service token' }, session: { type: 'apiKey', in: 'cookie', name: 'tf_cp_session' } },
      schemas: { Error: { type: 'object', properties: { error: { type: 'string' } }, required: ['error'] } },
    },
    tags: [...new Set(Object.values(sorted).flatMap((ops) => Object.values(ops).map((o) => (o as { tags: string[] }).tags[0])))].sort().map((name) => ({ name })),
    paths: sorted,
  };
}

/** Postman v2.1 collection: one folder per tag, {{baseUrl}} / {{token}} / {{pid}} variables. */
export function postmanFrom(doc: ReturnType<typeof buildOpenApi>) {
  const folders = new Map<string, unknown[]>();
  for (const [p, ops] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(ops) as [string, { tags: string[]; summary: string; description: string }][]) {
      const raw = `{{baseUrl}}${p.replace(/\{(\w+)\}/g, '{{$1}}')}`;
      const item = {
        name: op.summary, request: {
          method: method.toUpperCase(), description: op.description,
          header: [{ key: 'Accept', value: 'application/json' }, ...(['post', 'put', 'patch'].includes(method) ? [{ key: 'Content-Type', value: 'application/json' }] : [])],
          url: { raw, host: ['{{baseUrl}}'], path: p.replace(/\{(\w+)\}/g, '{{$1}}').split('/').filter(Boolean) },
          ...(['post', 'put', 'patch'].includes(method) ? { body: { mode: 'raw', raw: '{}', options: { raw: { language: 'json' } } } } : {}),
        },
      };
      const tag = op.tags[0];
      if (!folders.has(tag)) folders.set(tag, []);
      folders.get(tag)!.push(item);
    }
  }
  return {
    info: { name: doc.info.title, description: doc.info.description, schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}', type: 'string' }] },
    variable: [{ key: 'baseUrl', value: 'http://localhost:4000' }, { key: 'token', value: 'tfp_paste-your-token' }, { key: 'pid', value: 'default' }],
    item: [...folders].map(([name, item]) => ({ name, item })),
  };
}
