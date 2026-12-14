/** Postman collections run by Newman, pure part: collection checks, variables used, and the JSON report parsed. */

export interface NewmanAssertion { name: string; ok: boolean; error?: string }
export interface NewmanRequest {
  name: string; folder: string; method: string; url: string; code?: number; status?: string; ms?: number;
  assertions: NewmanAssertion[]; error?: string; failed: boolean;
}
export interface NewmanResult {
  stats: { requests: number; failedRequests: number; assertions: number; failedAssertions: number; avgMs: number; durationMs: number };
  requests: NewmanRequest[];
}

const MAX_REQUESTS = 500;

/** A Postman v2.0 / v2.1 collection with at least one request. */
export function checkCollection(text: string): { name: string; requests: number } {
  let c: any;
  try { c = JSON.parse(text); } catch { throw new Error('Not JSON: export the collection from Postman as Collection v2.1'); }
  const c2 = c?.collection ?? c; // the Postman API wraps it
  if (!c2?.info || !Array.isArray(c2.item)) throw new Error('Not a Postman collection (info and item are missing)');
  if (c2.info.schema && !/collection\/v2\.[01]\.0/.test(String(c2.info.schema))) throw new Error('Only Postman Collection v2.0 and v2.1 are supported');
  let requests = 0;
  const walk = (items: any[]) => { for (const it of items ?? []) { if (it?.request) requests++; if (Array.isArray(it?.item)) walk(it.item); } };
  walk(c2.item);
  if (!requests) throw new Error('The collection has no requests');
  return { name: String(c2.info.name ?? 'Collection').slice(0, 120), requests };
}

/** {{names}} a collection refers to, so only those secrets are handed to Newman. */
export function variablesUsed(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) out.add(m[1]);
  return out;
}

const urlText = (u: any): string => {
  if (!u) return '';
  if (typeof u === 'string') return u;
  if (u.raw) return String(u.raw);
  const host = Array.isArray(u.host) ? u.host.join('.') : u.host ?? '';
  const p = Array.isArray(u.path) ? u.path.join('/') : u.path ?? '';
  return `${u.protocol ? `${u.protocol}://` : ''}${host}${u.port ? `:${u.port}` : ''}${p ? `/${p}` : ''}`;
};

/** Newman's `--reporters json` export. */
export function parseNewmanReport(json: any): NewmanResult {
  const run = json?.run ?? {};
  const folderOf = new Map<string, string>();
  const walk = (items: any[], folder: string) => {
    for (const it of items ?? []) {
      if (Array.isArray(it?.item)) walk(it.item, folder ? `${folder} / ${it.name}` : String(it.name ?? ''));
      else if (it?.id) folderOf.set(String(it.id), folder);
    }
  };
  walk(json?.collection?.item ?? [], '');
  const requests: NewmanRequest[] = [];
  let total = 0, sum = 0;
  for (const e of run.executions ?? []) {
    const assertions: NewmanAssertion[] = (e.assertions ?? []).filter((a: any) => !a.skipped).map((a: any) => ({
      name: String(a.assertion ?? 'assertion').slice(0, 300), ok: !a.error, ...(a.error ? { error: String(a.error.message ?? a.error.name ?? 'failed').slice(0, 500) } : {}),
    }));
    const error = e.requestError ? String(e.requestError.message ?? e.requestError.code ?? 'request failed').slice(0, 500) : undefined;
    const ms = typeof e.response?.responseTime === 'number' ? e.response.responseTime : undefined;
    if (ms !== undefined) { total++; sum += ms; }
    if (requests.length < MAX_REQUESTS) {
      requests.push({
        name: String(e.item?.name ?? 'request').slice(0, 200), folder: folderOf.get(String(e.item?.id)) ?? '',
        method: String(e.request?.method ?? 'GET'), url: urlText(e.request?.url).slice(0, 500),
        ...(e.response ? { code: Number(e.response.code), status: String(e.response.status ?? '') } : {}), ...(ms !== undefined ? { ms } : {}),
        assertions, ...(error ? { error } : {}), failed: !!error || assertions.some((a) => !a.ok),
      });
    }
  }
  const st = run.stats ?? {};
  const t = run.timings ?? {};
  return {
    stats: {
      requests: Number(st.requests?.total ?? requests.length), failedRequests: Number(st.requests?.failed ?? 0),
      assertions: Number(st.assertions?.total ?? 0), failedAssertions: Number(st.assertions?.failed ?? 0),
      avgMs: total ? Math.round(sum / total) : 0, durationMs: t.completed && t.started ? Number(t.completed) - Number(t.started) : 0,
    },
    requests,
  };
}

export function requestMarkdown(r: NewmanRequest, collection: string, target: string, runId: string) {
  return [
    `**Postman collection:** ${collection} · **Run:** ${runId} · **Target:** ${target}`,
    `**Request:** ${r.folder ? `${r.folder} / ` : ''}${r.name}`,
    '', `\`${r.method} ${r.url}\` → ${r.code ?? 'no response'} ${r.status ?? ''}${r.ms !== undefined ? ` in ${r.ms} ms` : ''}`,
    ...(r.error ? ['', `**Request error:** ${r.error}`] : []),
    ...(r.assertions.length ? ['', '**Assertions:**', ...r.assertions.map((a) => `- ${a.ok ? '✅' : '❌'} ${a.name}${a.error ? `: ${a.error}` : ''}`)] : []),
  ].join('\n');
}
