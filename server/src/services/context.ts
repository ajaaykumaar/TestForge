/**
 * What an AI needs to write a spec that compiles: the authoring contract plus the live page-object
 * API extracted from source. Shared by "Copy AI prompt", server-side generation and MCP.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DOCS_DIR, FRAMEWORK_DIR } from '../config';

/** Compact API surface of pages/components/fixtures, extracted from source, for AI prompts. */
export function frameworkContext() {
  const read = (dir: string) => fs.readdirSync(path.join(FRAMEWORK_DIR, dir)).filter((f) => f.endsWith('.ts') && f !== 'index.ts').map((f) => {
    const src = fs.readFileSync(path.join(FRAMEWORK_DIR, dir, f), 'utf8');
    const classes = [...src.matchAll(/export (?:abstract )?class (\w+)(?: extends (\w+))?/g)].map((m) => ({ name: m[1], extends: m[2] }));
    const methods = [...src.matchAll(/^\s{2}(?:async )?(\w+)\(([^)]*)\)(?::\s*[^{]+)?\s*\{/gm)].map((m) => `${m[1]}(${m[2].replace(/\s+/g, ' ')})`).filter((m) => !/^(constructor|if|for|while|switch|get)\(/.test(m));
    const ui = [...src.matchAll(/^\s{4}(\w+): this\./gm)].map((m) => m[1]);
    const routePath = src.match(/readonly path(?:: string)? = '([^']+)'/)?.[1];
    return { file: `${dir}/${f}`, classes, path: routePath, methods, uiLocators: ui };
  });
  return {
    pages: read('pages'),
    components: read('components'),
    pageManager: 'pm.home | pm.login | pm.catalog | pm.cart | pm.checkout | pm.orders | pm.adminOrders | pm.product(id)',
    fixtures: ['page', 'pm', 'diagnostics', 'actor(role)', 'api', 'apiAs(role)', 'gql', 'network'],
    matchers: ['toMatchSchema(zodSchema)', 'toBeWithinBudget(budget, label)'],
    tags: { types: ['@smoke', '@sanity', '@e2e', '@regression', '@api', '@visual', '@a11y', '@perf', '@security', '@crossbrowser', '@integration', '@health'], traceability: ['@sprint-<n>', '@epic-<KEY>', '@story-<KEY>'], other: ['@destructive'] },
    examples: ['tests/regression/cart-promo.spec.ts', 'tests/e2e/checkout-multi-role.spec.ts', 'tests/api/catalog-contract.api.spec.ts'],
  };
}

export const authoringGuide = () => fs.readFileSync(path.join(DOCS_DIR, 'AI_TEST_AUTHORING.md'), 'utf8');

export interface AuthoringTask { story: string; sprint?: string; epic?: string; type: string; criteria: string }

/** The contract and framework API: stable across requests (cacheable prefix for providers that cache). */
export function authoringContext() {
  const ctx = frameworkContext();
  const api = {
    pages: ctx.pages.map((p) => ({ file: p.file, path: p.path, methods: p.methods, ui: p.uiLocators })),
    components: ctx.components.map((c) => ({ file: c.file, methods: c.methods })),
    fixtures: ctx.fixtures, matchers: ctx.matchers,
  };
  return `${authoringGuide()}\n\n## Live framework API\n${JSON.stringify(api, null, 1)}\n`;
}

/** The per-story task. */
export function authoringTask(t: AuthoringTask) {
  const story = t.story.toUpperCase();
  const epic = t.epic?.toUpperCase();
  const sprint = t.sprint?.replace(/^sprint-/i, '');
  return `## Your task
Write ONE spec file for story ${story}${epic ? ` (epic ${epic})` : ''}${sprint ? ` in sprint ${sprint}` : ''}.
Tags on every test: '@${t.type}'${sprint ? `, '@sprint-${sprint}'` : ''}${epic ? `, '@epic-${epic}'` : ''}, '@story-${story}'.
Acceptance criteria:
${t.criteria.trim()}
`;
}

/** Full prompt for pasting into any AI tool. */
export const authoringPrompt = (t: AuthoringTask) => `${authoringContext()}\n${authoringTask(t)}`;
