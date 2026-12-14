// Test plan & test cases from a requirements document (PRD / FRD / BRD).
// Upload (PDF, DOCX, MD, TXT, HTML) or paste text → server analysis → plan, cases, traceability, review findings.
// Everything rendered here comes from an untrusted document: always esc().
import { $, $$, api, BADGE, can, esc, modal, toast } from './core.js';

const ACCEPT = '.pdf,.docx,.md,.markdown,.txt,.html,.htm';
const TYPE_CLS = {
  Positive: BADGE.pass, Negative: BADGE.fail, Boundary: BADGE.flaky, 'False Positive': BADGE.flaky, Security: BADGE.fail,
  Performance: BADGE.info, Accessibility: BADGE.info, E2E: BADGE.info, Compatibility: BADGE.idle,
};
const SEV_CLS = { High: BADGE.fail, Medium: BADGE.flaky, Low: BADGE.idle };
const chip = (text, cls = 'bg-surface-container-high border border-outline-variant text-on-surface-variant') => `<span class="px-1.5 py-0.5 rounded-sm ${cls} font-mono text-mono-sm whitespace-nowrap">${esc(text)}</span>`;
const STORY_KEY_RE = /^[A-Z][A-Z0-9]{1,9}-\d{1,6}$/;

/** Opens the upload dialog. `onGenerateSpec(prefill)` hands a requirement to the existing spec generator. */
export async function openTestPlanFlow({ onGenerateSpec } = {}) {
  const [providers, plans] = await Promise.all([api('/ai/providers').catch(() => []), api('/testplans').catch(() => [])]);
  const ready = providers.filter((p) => p.ready);
  const recent = plans.slice(0, 8).map((p) => `
    <li class="flex items-center justify-between gap-gutter-sm p-gutter-sm rounded bg-surface-container-low border border-outline-variant">
      <span class="flex flex-col min-w-0"><span class="font-label text-label-md text-on-surface truncate">${esc(p.title)}</span>
        <span class="font-mono text-mono-sm text-on-surface-variant truncate">${esc(p.doc)} · ${esc(p.docType)} · ${p.requirements} req · ${p.cases} cases · ${esc(p.createdAt.slice(0, 10))} · ${esc(p.createdBy)}</span></span>
      <button type="button" data-open-plan="${esc(p.id)}" class="shrink-0 font-label text-label-md text-secondary hover:underline">Open</button>
    </li>`).join('');
  let opened = null;
  const pending = modal({
    title: 'Test plan from requirements',
    subtitle: 'Upload a PRD, FRD or BRD (PDF, Word .docx, Markdown, text or HTML, up to 20 MB) or paste its text. TestForge extracts the requirements, reviews them for ambiguity, and designs a test plan with positive, negative, boundary, false-positive, security, performance and accessibility test cases plus a traceability matrix. The uploaded file is not stored.',
    wide: true,
    fields: [
      { name: 'file', label: 'Requirements document', type: 'file' },
      { name: 'text', label: 'or paste the requirements text', type: 'textarea', rows: 5, placeholder: 'FR-1: The system shall …\nAs a customer, I want … so that …' },
      { name: 'docType', label: 'Document type', type: 'select', value: 'auto', options: [{ value: 'auto', label: 'Detect automatically' }, { value: 'PRD', label: 'PRD: product requirements' }, { value: 'FRD', label: 'FRD: functional requirements' }, { value: 'BRD', label: 'BRD: business requirements' }, { value: 'SRS', label: 'SRS: software requirements specification' }] },
      { name: 'product', label: 'Product / release name (optional)', placeholder: 'Acme Expenses 2.0' },
      { name: 'mode', label: 'Analysis', type: 'select', value: 'rules', options: [{ value: 'rules', label: 'Rules-based: deterministic, the document stays on this server' }, ...ready.map((p) => ({ value: `ai:${p.id}`, label: `Rules + AI (${p.name} · ${p.model}): the document text is sent to ${p.name}` }))],
        hint: ready.length ? 'AI-assisted mode adds cases and open questions; every AI item is validated and marked "AI".' : 'AI-assisted mode appears here once an admin enables an AI provider under Environments & CI → Integrations.' },
    ],
    extra: recent ? `<section class="flex flex-col gap-gutter-xs"><h3 class="font-label text-label-lg text-on-surface">Recent test plans</h3><ul class="flex flex-col gap-gutter-xs max-h-56 overflow-y-auto">${recent}</ul></section>` : '',
    submitLabel: 'Generate test plan',
    onSubmit: async (v, ui) => {
      const input = $('input[type="file"]', ui.overlay);
      const f = input?.files?.[0];
      const [mode, provider] = v.mode.startsWith('ai:') ? ['ai', v.mode.slice(3)] : ['rules', ''];
      const submit = $('button[type="submit"]', ui.overlay);
      submit.textContent = mode === 'ai' ? 'Analysing with AI… (can take a few minutes)' : 'Analysing…';
      try {
        if (f) {
          if (f.size > 20 * 1024 * 1024) throw new Error('The file is larger than 20 MB.');
          const q = new URLSearchParams({ name: f.name, docType: v.docType, product: v.product, mode, ...(provider ? { provider } : {}) });
          const res = await fetch(`/api/testplans/upload?${q}`, { method: 'POST', body: f, headers: { 'content-type': 'application/octet-stream' } });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error ?? `Upload failed (${res.status})`);
          return data;
        }
        if (!v.text.trim()) throw new Error('Choose a document or paste the requirements text.');
        return await api('/testplans/text', { method: 'POST', body: { text: v.text, name: 'pasted-requirements.txt', docType: v.docType, product: v.product, mode, provider: provider || undefined } });
      } finally {
        submit.textContent = 'Generate test plan';
      }
    },
  });
  const overlay = $$('form[role="dialog"]').pop()?.parentElement;
  $('input[type="file"]', overlay)?.setAttribute('accept', ACCEPT);
  overlay?.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-open-plan]');
    if (!b) return;
    opened = b.dataset.openPlan;
    $('[data-close]', overlay).click();
  });
  const rec = await pending;
  if (opened) return showPlan(await api(`/testplans/${encodeURIComponent(opened)}`), { onGenerateSpec });
  if (!rec) return;
  toast(`${rec.analysis.stats.requirements} requirement(s) → ${rec.analysis.stats.cases} test case(s), ${rec.analysis.findings.length} review finding(s)`, 'success');
  return showPlan(rec, { onGenerateSpec });
}

function casesHtml(a, filter = {}) {
  const q = (filter.q ?? '').toLowerCase();
  const list = a.cases.filter((c) => (!filter.type || c.type === filter.type) && (!filter.req || c.requirementId === filter.req) && (!q || `${c.id} ${c.title} ${c.requirementId}`.toLowerCase().includes(q)));
  if (!list.length) return '<p class="font-body text-body-sm text-on-surface-variant">No test cases match.</p>';
  return `<p class="font-mono text-mono-sm text-on-surface-variant">${list.length} of ${a.cases.length} test case(s)</p>` + list.slice(0, 400).map((c) => `
    <details class="rounded bg-surface-container-low border border-outline-variant">
      <summary class="flex flex-wrap items-center gap-gutter-xs p-gutter-sm cursor-pointer">
        <span class="font-mono text-mono-sm text-on-surface-variant">${esc(c.id)}</span>${chip(c.requirementId, BADGE.info)}${chip(c.type, TYPE_CLS[c.type])}${chip(c.priority)}${c.source === 'ai' ? chip('AI', BADGE.flaky) : ''}
        <span class="font-body text-body-sm text-on-surface">${esc(c.title)}</span>
      </summary>
      <div class="px-gutter-md pb-gutter-md flex flex-col gap-gutter-xs font-body text-body-sm text-on-surface-variant">
        <p><b class="text-on-surface">Technique:</b> ${esc(c.technique)} · <b class="text-on-surface">Automation:</b> ${esc(c.automation)} · ${esc(c.tags.join(' '))}</p>
        <p><b class="text-on-surface">Preconditions:</b> ${esc(c.preconditions)}</p>
        <ol class="list-decimal pl-6">${c.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
        <p><b class="text-on-surface">Test data:</b> ${esc(c.testData)}</p>
        <p><b class="text-on-surface">Expected:</b> ${esc(c.expected)}</p>
      </div>
    </details>`).join('');
}

function requirementsHtml(a) {
  return a.requirements.map((r) => {
    const n = a.cases.filter((c) => c.requirementId === r.id).length;
    return `<article class="p-gutter-sm rounded bg-surface-container-low border border-outline-variant flex flex-col gap-gutter-xs">
      <header class="flex flex-wrap items-center gap-gutter-xs">${chip(r.id, BADGE.info)}${chip(r.priority)}${chip(r.kind)}${r.source === 'ai' ? chip('AI', BADGE.flaky) : ''}
        <span class="font-mono text-mono-sm text-on-surface-variant">${esc(r.section)}</span>
        <span class="ml-auto flex items-center gap-gutter-sm">
          <button type="button" data-show-cases="${esc(r.id)}" class="font-label text-label-md text-secondary hover:underline">${n} test case${n === 1 ? '' : 's'}</button>
          <button type="button" data-gen-spec="${esc(r.id)}" data-requires="run" class="font-label text-label-md text-secondary hover:underline">Generate Playwright spec</button>
        </span></header>
      <p class="font-body text-body-sm text-on-surface">${esc(r.text)}</p>
      ${r.acceptance.length ? `<ul class="list-disc pl-6 font-body text-body-sm text-on-surface-variant">${r.acceptance.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    </article>`;
  }).join('') || '<p class="font-body text-body-sm text-on-surface-variant">No requirements were identified.</p>';
}

function findingsHtml(a) {
  return a.findings.length ? `<ul class="flex flex-col gap-gutter-xs">${a.findings.map((f) => `
    <li class="p-gutter-sm rounded bg-surface-container-low border border-outline-variant flex flex-col gap-gutter-xs">
      <span class="flex flex-wrap items-center gap-gutter-xs">${chip(f.severity, SEV_CLS[f.severity])}${chip(f.requirementId, BADGE.info)}<span class="font-body text-body-sm text-on-surface">${esc(f.issue)}</span></span>
      <span class="font-body text-body-sm text-on-surface-variant">${esc(f.suggestion)}</span>
    </li>`).join('')}</ul>` : '<p class="font-body text-body-sm text-on-surface-variant">No findings: every requirement is specific and testable.</p>';
}

function planHtml(a) {
  return a.plan.map((s) => `
    <section class="flex flex-col gap-gutter-xs">
      <h3 class="font-label text-label-lg text-on-surface">${esc(s.title)}</h3>
      ${s.body ? `<p class="font-body text-body-sm text-on-surface-variant">${esc(s.body)}</p>` : ''}
      ${s.items?.length ? `<ul class="list-disc pl-6 font-body text-body-sm text-on-surface-variant">${s.items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : ''}
      ${s.table ? `<div class="overflow-x-auto"><table class="w-full text-left font-body text-body-sm"><thead><tr>${s.table.headers.map((h) => `<th scope="col" class="px-gutter-sm py-1 border-b border-outline-variant text-on-surface">${esc(h)}</th>`).join('')}</tr></thead>
        <tbody>${s.table.rows.map((r) => `<tr>${r.map((c) => `<td class="px-gutter-sm py-1 border-b border-outline-variant text-on-surface-variant align-top">${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : ''}
    </section>`).join('');
}

export async function showPlan(rec, { onGenerateSpec } = {}) {
  const a = rec.analysis;
  const types = Object.entries(a.stats.byType).map(([t, n]) => chip(`${t} ${n}`, TYPE_CLS[t])).join('');
  const base = `/api/testplans/${encodeURIComponent(rec.id)}/export?format=`;
  const tabs = [['cases', `Test cases (${a.cases.length})`], ['reqs', `Requirements & traceability (${a.requirements.length})`], ['findings', `Review findings (${a.findings.length})`], ['plan', 'Test plan']];
  const tabBtn = (id, label, on) => `<button type="button" role="tab" id="tp-tab-${id}" aria-controls="tp-panel-${id}" aria-selected="${on}" tabindex="${on ? 0 : -1}" data-tab="${id}" class="font-label text-label-md pb-1 ${on ? 'text-on-surface border-b-2 border-primary' : 'text-on-surface-variant hover:text-on-surface'}">${esc(label)}</button>`;
  const extra = `
    <div class="flex flex-wrap items-center gap-gutter-xs">
      ${chip(`${a.stats.requirements} requirements`, BADGE.info)}${chip(`${a.stats.cases} test cases`, BADGE.pass)}${chip(`${a.stats.coverage}% requirement coverage`, a.stats.coverage === 100 ? BADGE.pass : BADGE.flaky)}${chip(`${a.findings.length} review findings`, a.findings.length ? BADGE.flaky : BADGE.pass)}
    </div>
    <div class="flex flex-wrap items-center gap-gutter-xs">${types}</div>
    <p class="font-mono text-mono-sm text-on-surface-variant">${esc(rec.doc.name)} · ${esc(a.docType)} · ${rec.doc.pages ? `${rec.doc.pages} page(s) · ` : ''}${rec.doc.words.toLocaleString()} words · ${rec.mode === 'ai' ? `rules + AI (${esc(rec.provider ?? '')})` : 'rules-based'} · ${esc(rec.createdAt.slice(0, 16).replace('T', ' '))} UTC · ${esc(rec.createdBy)}</p>
    ${rec.warnings.length ? `<div role="status" class="p-gutter-sm rounded bg-surface-container-low border border-outline-variant font-body text-body-sm text-on-warning-container">${rec.warnings.map(esc).join('<br>')}</div>` : ''}
    <div class="flex flex-wrap items-center gap-gutter-sm">
      <a href="${base}xlsx" download class="font-label text-label-md text-secondary hover:underline">Download Excel (.xlsx)</a>
      <a href="${base}md" download class="font-label text-label-md text-secondary hover:underline">Test plan (.md)</a>
      <a href="${base}csv" download class="font-label text-label-md text-secondary hover:underline">Test cases (.csv for TestRail / Xray / Zephyr)</a>
      <button type="button" data-delete-plan data-requires="run" class="ml-auto font-label text-label-md text-on-error-container hover:underline">Delete plan</button>
    </div>
    <div role="tablist" aria-label="Test plan views" class="flex flex-wrap gap-gutter-md border-b border-outline-variant">${tabs.map(([id, l], i) => tabBtn(id, l, i === 0)).join('')}</div>
    <div id="tp-panel-cases" role="tabpanel" aria-labelledby="tp-tab-cases" class="flex flex-col gap-gutter-xs">
      <div class="flex flex-wrap gap-gutter-sm">
        <label class="flex items-center gap-gutter-xs font-label text-label-md text-on-surface-variant">Type
          <select data-filter-type class="rounded bg-surface-container-low border border-outline-variant px-gutter-sm py-1 font-mono text-mono-sm text-on-surface"><option value="">All</option>${Object.keys(a.stats.byType).map((t) => `<option>${esc(t)}</option>`).join('')}</select></label>
        <label class="flex items-center gap-gutter-xs font-label text-label-md text-on-surface-variant">Requirement
          <select data-filter-req class="rounded bg-surface-container-low border border-outline-variant px-gutter-sm py-1 font-mono text-mono-sm text-on-surface"><option value="">All</option>${a.requirements.map((r) => `<option>${esc(r.id)}</option>`).join('')}</select></label>
        <input data-filter-q type="search" aria-label="Search test cases" placeholder="Search test cases" class="flex-1 min-w-40 rounded bg-surface-container-low border border-outline-variant px-gutter-sm py-1 font-mono text-mono-sm text-on-surface">
      </div>
      <div data-cases class="flex flex-col gap-gutter-xs max-h-[50vh] overflow-y-auto">${casesHtml(a)}</div>
    </div>
    <div id="tp-panel-reqs" role="tabpanel" aria-labelledby="tp-tab-reqs" hidden class="flex flex-col gap-gutter-xs max-h-[60vh] overflow-y-auto">${requirementsHtml(a)}</div>
    <div id="tp-panel-findings" role="tabpanel" aria-labelledby="tp-tab-findings" hidden class="max-h-[60vh] overflow-y-auto">${findingsHtml(a)}</div>
    <div id="tp-panel-plan" role="tabpanel" aria-labelledby="tp-tab-plan" hidden class="flex flex-col gap-gutter-md max-h-[60vh] overflow-y-auto">${planHtml(a)}</div>`;

  const pending = modal({ title: `Test plan: ${a.title}`, wide: true, extra, submitLabel: 'Download Excel', onSubmit: () => { location.href = `${base}xlsx`; return false; } });
  const ov = $$('form[role="dialog"]').pop()?.parentElement;
  const filter = { type: '', req: '', q: '' };
  const renderCases = () => { $('[data-cases]', ov).innerHTML = casesHtml(a, filter); };
  const select = (id) => {
    $$('[role="tab"]', ov).forEach((t) => {
      const on = t.dataset.tab === id;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      t.className = `font-label text-label-md pb-1 ${on ? 'text-on-surface border-b-2 border-primary' : 'text-on-surface-variant hover:text-on-surface'}`;
      $(`#tp-panel-${t.dataset.tab}`, ov).hidden = !on;
    });
  };
  $('[role="tablist"]', ov).addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const all = $$('[role="tab"]', ov);
    const i = all.findIndex((t) => t.getAttribute('aria-selected') === 'true');
    const next = all[(i + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length];
    select(next.dataset.tab);
    next.focus();
  });
  $('[data-filter-type]', ov).addEventListener('change', (e) => { filter.type = e.target.value; renderCases(); });
  $('[data-filter-req]', ov).addEventListener('change', (e) => { filter.req = e.target.value; renderCases(); });
  $('[data-filter-q]', ov).addEventListener('input', (e) => { filter.q = e.target.value; renderCases(); });
  ov.addEventListener('click', async (e) => {
    const tab = e.target.closest('[data-tab]');
    if (tab) return select(tab.dataset.tab);
    const show = e.target.closest('[data-show-cases]');
    if (show) { filter.req = show.dataset.showCases; $('[data-filter-req]', ov).value = filter.req; renderCases(); return select('cases'); }
    const gen = e.target.closest('[data-gen-spec]');
    if (gen && !gen.dataset.gated) {
      const r = a.requirements.find((x) => x.id === gen.dataset.genSpec);
      const cases = a.cases.filter((c) => c.requirementId === r.id);
      const criteria = [`Requirement ${r.id}: ${r.text}`, ...r.acceptance.map((x) => `- ${x}`), '', 'Test cases to automate:', ...cases.filter((c) => c.automation !== 'Manual').slice(0, 12).map((c) => `- [${c.type}] ${c.title} → expected: ${c.expected}`)].join('\n').slice(0, 19_000);
      onGenerateSpec?.({ story: STORY_KEY_RE.test(r.id) ? r.id : '', name: r.text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40).replace(/-+$/, ''), criteria, type: r.categories.includes('security') ? 'security' : r.kind === 'user-story' ? 'e2e' : 'regression' });
      return;
    }
    if (e.target.closest('[data-delete-plan]') && can('run')) {
      const ok = await modal({ title: 'Delete test plan', subtitle: `Delete "${esc(a.title)}"? Files you already downloaded are not affected.`, submitLabel: 'Delete test plan' });
      if (!ok) return;
      try { await api(`/testplans/${encodeURIComponent(rec.id)}`, { method: 'DELETE' }); toast('Test plan deleted', 'success'); $('[data-close]', ov).click(); } catch (err) { toast(err.message, 'error'); }
    }
  });
  return pending;
}
