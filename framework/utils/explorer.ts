/**
 * Exploratory-testing engine. Deterministic for a given seed: it crawls same-origin pages,
 * fuzzes forms with hostile inputs, clicks safe controls, and records anything that looks like a
 * bug, each with the steps that led to it and a screenshot. No AI involved.
 */
import AxeBuilder from '@axe-core/playwright';
import type { Dialog, Locator, Page, TestInfo } from '@playwright/test';
import type { ExploreSettings } from '../config/env';
import { WCAG21_AA } from './a11y';

export type Severity = 'critical' | 'major' | 'minor';
export interface Finding {
  id: string;
  severity: Severity;
  kind: 'server-error' | 'broken-link' | 'js-error' | 'console-error' | 'xss' | 'error-text' | 'broken-image' | 'slow-page' | 'a11y' | 'request-failed';
  title: string;
  url: string;
  role: string;
  detail?: string;
  steps: string[];
  screenshot?: string;
}
export interface ExploreResult { role: string; seed: number; pagesVisited: string[]; actions: number; findings: Finding[]; durationMs: number }

/** Inputs that commonly break validation, encoding or rendering. The XSS probe calls alert() if it executes. */
export const FUZZ = {
  xss: `"><img src=x onerror=alert('tf-xss')>`,
  long: 'A'.repeat(5000),
  unicode: 'Zoë 测试 🚀 ‮evil',
  sql: `' OR '1'='1' --`,
  negative: '-1',
  huge: '99999999999999999999',
  blank: '   ',
};
const FUZZ_KEYS = Object.keys(FUZZ) as (keyof typeof FUZZ)[];
/** Elements can disappear after an action; never wait long to read them. */
const attr = (l: Locator, name: string) => l.getAttribute(name, { timeout: 1_000 }).catch(() => null);
const textOf = (l: Locator) => l.innerText({ timeout: 1_000 }).catch(() => '');
const DESTRUCTIVE = /\b(delete|remove|destroy|log ?out|sign ?out|cancel|pay|place order|purchase|deactivate|reset)\b/i;
const ERROR_TEXT = /(Traceback \(most recent call last\)|Unhandled (exception|rejection)|Internal Server Error|\bat [\w.$<>]+ \([^)]*:\d+:\d+\)|\bundefined\b|\bNaN\b|\[object Object\])/;

/** Small seeded PRNG (mulberry32) so a run can be reproduced with the same seed. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Collapses ids so /product/p-101 and /product/p-102 count as one page shape. */
export function pageShape(u: URL) {
  const p = u.pathname.replace(/\/[a-z]*-?\d+[\w-]*/gi, '/:id').replace(/\/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '/:uuid');
  const q = [...u.searchParams.keys()].sort().join('&');
  return q ? `${p}?${q}` : p;
}

export async function explore(page: Page, testInfo: TestInfo, cfg: ExploreSettings, role: string): Promise<ExploreResult> {
  const t0 = Date.now();
  const rand = rng(cfg.seed + role.length * 7919);
  const origin = new URL(testInfo.project.use.baseURL ?? page.url()).origin;
  const findings: Finding[] = [];
  const seen = new Set<string>();
  const shapes = new Map<string, number>();
  const visited: string[] = [];
  const queue: { url: string; from?: string }[] = cfg.start.map((s) => ({ url: new URL(s, origin).toString() }));
  let steps: string[] = [];
  let actions = 0;
  let shots = 0;

  const add = async (f: Omit<Finding, 'id' | 'steps' | 'role' | 'url'> & { url?: string }) => {
    const url = f.url ?? page.url();
    const key = `${f.kind}|${f.title}|${pageShape(new URL(url, origin))}`;
    if (findings.some((x) => `${x.kind}|${x.title}|${pageShape(new URL(x.url, origin))}` === key)) return;
    const finding: Finding = { ...f, url, role, id: `F${String(findings.length + 1).padStart(3, '0')}-${role}`, steps: [...steps] };
    if (shots < 25 && f.severity !== 'minor') {
      try {
        const file = testInfo.outputPath(`${finding.id}.png`);
        await page.screenshot({ path: file, fullPage: false });
        await testInfo.attach(`finding-${finding.id}`, { path: file, contentType: 'image/png' });
        finding.screenshot = `finding-${finding.id}`;
        shots++;
      } catch { /* page gone */ }
    }
    findings.push(finding);
  };

  // Passive observers for the whole session.
  const pending: Promise<unknown>[] = [];
  page.on('pageerror', (e) => { pending.push(add({ severity: 'major', kind: 'js-error', title: `Uncaught ${e.name}: ${e.message.split('\n')[0].slice(0, 160)}`, detail: e.stack?.slice(0, 1500) })); });
  page.on('console', (m) => {
    if (m.type() !== 'error' || /favicon|Failed to load resource/.test(m.text())) return;
    pending.push(add({ severity: 'minor', kind: 'console-error', title: `Console error: ${m.text().slice(0, 160)}` }));
  });
  page.on('response', (r) => {
    if (!r.url().startsWith(origin)) return;
    if (r.status() >= 500) pending.push(add({ severity: 'critical', kind: 'server-error', title: `${r.status()} from ${r.request().method()} ${new URL(r.url()).pathname}`, detail: `Request: ${r.request().method()} ${r.url()}` }));
  });
  page.on('requestfailed', (r) => {
    const err = r.failure()?.errorText ?? '';
    if (r.url().startsWith(origin) && !/ERR_ABORTED|NS_BINDING_ABORTED|cancelled/i.test(err)) pending.push(add({ severity: 'minor', kind: 'request-failed', title: `Request failed: ${new URL(r.url()).pathname} (${err})` }));
  });
  const onDialog = async (d: Dialog) => {
    if (d.message().includes('tf-xss')) await add({ severity: 'critical', kind: 'xss', title: 'Script injection executed (XSS)', detail: `alert("${d.message()}") ran after submitting ${FUZZ.xss}` });
    await d.dismiss().catch(() => {});
  };
  page.on('dialog', onDialog);

  const inspect = async (context: string) => {
    const text = await page.locator('main, body').first().innerText().catch(() => '');
    const m = text.match(ERROR_TEXT);
    if (m) await add({ severity: 'major', kind: 'error-text', title: `Error text visible on page: "${m[0].slice(0, 60)}"`, detail: `${context}. Context: …${text.slice(Math.max(0, m.index! - 80), m.index! + 120).replace(/\s+/g, ' ')}…` });
    const broken = await page.locator('img').evaluateAll((imgs) => (imgs as HTMLImageElement[]).filter((i) => i.complete && i.naturalWidth === 0 && i.src).map((i) => i.src)).catch(() => [] as string[]);
    for (const src of broken.slice(0, 3)) await add({ severity: 'minor', kind: 'broken-image', title: `Broken image ${new URL(src, origin).pathname}` });
  };

  while (queue.length && visited.length < cfg.maxPages) {
    const { url, from } = queue.shift()!;
    const u = new URL(url);
    const shape = pageShape(u);
    if (seen.has(u.pathname + u.search) || (shapes.get(shape) ?? 0) >= 2) continue;
    seen.add(u.pathname + u.search);
    shapes.set(shape, (shapes.get(shape) ?? 0) + 1);
    steps = [`Sign in as ${role}`, ...(from ? [`Open ${new URL(from).pathname}${new URL(from).search}`, `Follow link to ${u.pathname}${u.search}`] : [`Open ${u.pathname}${u.search}`])];

    const started = Date.now();
    const res = await page.goto(url, { waitUntil: 'load' }).catch((e: Error) => { pending.push(add({ severity: 'major', kind: 'request-failed', title: `Navigation failed: ${u.pathname}`, detail: e.message.split('\n')[0], url })); return null; });
    const ms = Date.now() - started;
    if (!res) continue;
    visited.push(u.pathname + u.search);
    const status = res.status();
    if (status === 404 || status === 410) await add({ severity: 'major', kind: 'broken-link', title: `Broken link → ${status} ${u.pathname}`, detail: from ? `Linked from ${from}` : undefined });
    else if (status >= 400 && status < 500 && status !== 401 && status !== 403) await add({ severity: 'minor', kind: 'broken-link', title: `${status} on ${u.pathname}` });
    if (ms > cfg.slowPageMs) await add({ severity: 'minor', kind: 'slow-page', title: `Slow page: ${u.pathname} took ${ms} ms (budget ${cfg.slowPageMs} ms)` });
    await inspect(`After opening ${u.pathname}`);

    if (cfg.a11y && status < 400) {
      const axe = await new AxeBuilder({ page }).withTags(WCAG21_AA).analyze().catch(() => null);
      for (const v of (axe?.violations ?? []).filter((x) => x.impact === 'critical' || x.impact === 'serious').slice(0, 5)) {
        await add({ severity: 'major', kind: 'a11y', title: `WCAG: ${v.help} (${v.id})`, detail: `${v.nodes.length} element(s), e.g. ${v.nodes[0]?.target.join(' ')}. ${v.helpUrl}` });
      }
    }

    // Discover links.
    const links = await page.locator('a[href]').evaluateAll((as) => (as as HTMLAnchorElement[]).map((a) => a.href)).catch(() => [] as string[]);
    for (const href of links) {
      try {
        const l = new URL(href);
        l.hash = '';
        if (l.origin === origin && !/logout|sign-?out|\.(pdf|zip|csv|png|jpe?g|svg)$/i.test(l.pathname) && !seen.has(l.pathname + l.search)) queue.push({ url: l.toString(), from: url });
      } catch { /* mailto:, javascript: */ }
    }
    if (cfg.maxActionsPerPage === 0 || status >= 400) continue;

    // Fuzz forms.
    let budget = cfg.maxActionsPerPage;
    const formCount = Math.min(3, await page.locator('form').count());
    for (let f = 0; f < formCount && budget > 0 && cfg.fuzz; f++) {
      const form = page.locator('form').nth(f);
      const method = ((await attr(form, 'method')) ?? 'get').toLowerCase();
      const action = (await attr(form, 'action')) ?? u.pathname;
      if (/logout|sign-?out/i.test(action)) continue;
      if (method !== 'get' && !cfg.allowDestructive && /delete|cancel|remove/i.test(action)) continue;
      const fuzzKey = FUZZ_KEYS[Math.floor(rand() * FUZZ_KEYS.length)];
      const value = FUZZ[fuzzKey];
      const inputs = form.locator('input:not([type=hidden]):not([type=submit]):not([type=checkbox]):not([type=radio]):not([type=file]):visible, textarea:visible');
      const n = Math.min(8, await inputs.count());
      if (!n) continue;
      const filled: string[] = [];
      for (let i = 0; i < n; i++) {
        const el = inputs.nth(i);
        const type = (await attr(el, 'type')) ?? 'text';
        const name = (await attr(el, 'name')) ?? (await attr(el, 'aria-label')) ?? `field ${i + 1}`;
        const v = type === 'number' ? (fuzzKey === 'huge' ? FUZZ.huge : FUZZ.negative) : type === 'email' && fuzzKey === 'long' ? `${'a'.repeat(300)}@x.io` : value;
        await el.fill(v, { timeout: 2_000 }).catch(() => {});
        filled.push(`${name}=${fuzzKey}`);
      }
      const submit = form.locator('button[type=submit], button:not([type]), input[type=submit]').first();
      const label = (await textOf(submit)) || 'submit';
      if (DESTRUCTIVE.test(label) && !cfg.allowDestructive) continue;
      steps.push(`Fill form ${f + 1} (${action}) with ${filled.join(', ')}`, `Click "${label.trim()}"`);
      actions++;
      budget--;
      await Promise.all([page.waitForLoadState('load').catch(() => {}), submit.click({ timeout: 3_000 }).catch(() => form.evaluate((el) => (el as HTMLFormElement).requestSubmit()).catch(() => {}))]);
      await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
      await inspect(`After submitting form ${f + 1} with ${fuzzKey} input`);
      steps.splice(-2);
      if (page.url() !== url) await page.goto(url, { waitUntil: 'load' }).catch(() => {});
    }

    // Click safe buttons outside forms.
    const buttons = page.locator('button:visible:not(form button), [role=button]:visible');
    const count = Math.min(10, await buttons.count());
    const order = [...Array(count).keys()].sort(() => rand() - 0.5);
    for (const i of order) {
      if (budget <= 0) break;
      const b = buttons.nth(i);
      const label = ((await textOf(b)) || (await attr(b, 'aria-label')) || '').trim();
      if (!label || (DESTRUCTIVE.test(label) && !cfg.allowDestructive)) continue;
      steps.push(`Click "${label.slice(0, 40)}"`);
      actions++;
      budget--;
      await b.click({ timeout: 3_000 }).catch(() => {});
      await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
      await inspect(`After clicking "${label.slice(0, 40)}"`);
      steps.pop();
      if (page.url() !== url) await page.goto(url, { waitUntil: 'load' }).catch(() => {});
    }
  }
  await Promise.allSettled(pending);
  page.off('dialog', onDialog);
  return { role, seed: cfg.seed, pagesVisited: visited, actions, findings, durationMs: Date.now() - t0 };
}
