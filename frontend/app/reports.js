import { $, $$, api, BADGE, byText, esc, fmtMs, can, hydrateShell, modal, qs, requires, setBadge, toast } from './core.js';
import { mountFindings, fileBug } from './explore.js';

const subtitle = $('main > header h1').nextElementSibling;
const headerRight = $('main > header').lastElementChild;
const [realCard, flakyCard, coverageCard] = $$('main section:first-of-type > article');
const visualSection = $$('main section').find((s) => s.querySelector('.diff-tab'));
const vitalsSection = $$('main section').find((s) => /Core Web Vitals/.test(s.querySelector('h2')?.textContent ?? ''));
const a11ySection = $$('main section').find((s) => /Axe Violations/.test(s.querySelector('h2')?.textContent ?? ''));
const quarantineBtn = requires($('#quarantine-btn'), 'admin');
const quarantineBadge = $('#quarantine-badge');

let report = null;
let visualIdx = 0;
let diffMode = 'diff';

// HTML report link, styled as the existing header badge.
const reportLink = document.createElement('a');
reportLink.className = 'px-gutter-sm py-1 rounded-sm bg-surface-container border border-outline-variant font-mono text-mono-sm text-secondary hover:underline';
reportLink.target = '_blank';
reportLink.rel = 'noopener';
reportLink.textContent = 'Open HTML report';
reportLink.hidden = true;
headerRight.prepend(reportLink);

// Retest (confirmation testing): re-run only this run's failed tests, once, without retries.
const retestBtn = document.createElement('button');
retestBtn.type = 'button';
retestBtn.className = 'inline-flex items-center gap-gutter-xs px-gutter-md py-1 rounded bg-surface-container-high border border-outline-variant text-on-surface font-label text-label-md hover:bg-surface-container-highest transition-colors duration-state-change';
retestBtn.innerHTML = '<span class="material-symbols-outlined text-[16px]" aria-hidden="true">replay</span><span>Retest failures</span>';
retestBtn.hidden = true;
requires(retestBtn, 'run');
headerRight.prepend(retestBtn);
retestBtn.addEventListener('click', async () => {
  if (retestBtn.dataset.gated || !report) return;
  try {
    const r = await api(`/runs/${report.run.id}/retest`, { method: 'POST', body: {} });
    location.href = `../live-execution-trace/LiveExecutionTrace.html?run=${encodeURIComponent(r.id)}`;
  } catch (e) { toast(`Retest not started: ${e.message}`, 'error'); }
});

function renderCards() {
  const r = report;
  subtitle.textContent = r.run ? `${r.run.id} · ${r.run.label} · ${r.run.env.name}` : 'No finished runs yet';
  if (r.run?.reportUrl) { reportLink.href = r.run.reportUrl; reportLink.hidden = false; }
  retestBtn.hidden = !r.realFailures.length;
  retestBtn.title = `Re-run the ${r.realFailures.length} failed test(s) once, without retries`;

  $('p.text-headline-lg', realCard).textContent = String(r.realFailures.length);
  $$('p', realCard)[1].textContent = r.realFailures.length ? `Failed across all ${r.maxRetries + 1} attempt${r.maxRetries ? 's' : ''}` : 'No deterministic failures';
  setBadge($('header span', realCard), r.realFailures.length ? 'BLOCKING' : 'CLEAR', r.realFailures.length ? BADGE.fail : BADGE.pass);
  realCard.style.cursor = r.realFailures.length ? 'pointer' : '';
  realCard.title = r.realFailures.map((t) => `[${t.project}] ${t.title}: ${t.error ?? t.classification}`).join('\n');
  // Keyboard and screen-reader access to the failure list (it was mouse-only).
  if (r.realFailures.length) {
    realCard.setAttribute('role', 'button');
    realCard.tabIndex = 0;
    realCard.setAttribute('aria-label', `Real failures: ${r.realFailures.length}. Open the list`);
  } else {
    realCard.removeAttribute('role');
    realCard.removeAttribute('tabindex');
    realCard.removeAttribute('aria-label');
  }

  $('p.text-headline-lg', flakyCard).textContent = String(r.flaky.length);
  $$('p', flakyCard)[1].textContent = r.flaky.length ? 'Passed on retry' : 'No flaky tests';
  flakyCard.title = r.flaky.map((t) => `[${t.project}] ${t.title} (retries: ${t.retries})`).join('\n');

  const cells = $$('.grid > div', coverageCard);
  const order = ['chromium', 'firefox', 'webkit', 'mobile-chrome', 'mobile-safari'];
  cells.forEach((cell, i) => {
    const c = r.coverage.find((x) => x.project === order[i]);
    const val = cell.children[1];
    val.textContent = c?.pct == null ? '—' : `${Math.round(c.pct)}%`;
    val.className = c?.pct == null ? 'text-on-surface-variant' : c.pct >= 98 ? 'text-on-success-container' : c.pct >= 90 ? 'text-on-warning-container' : 'text-on-error-container';
    cell.title = c ? `${c.passed}/${c.ran} passed` : 'not run';
  });
  const targets = r.coverage.filter((c) => c.ran > 0).length;
  setBadge($('header span', coverageCard), `${targets} TARGET${targets === 1 ? '' : 'S'}`, targets ? BADGE.pass : BADGE.idle);
}

async function renderQuarantine() {
  const q = await api('/quarantine');
  const ids = new Set(q.map((x) => x.testId));
  const all = report.flaky.length && report.flaky.every((t) => ids.has(t.id));
  quarantineBadge.textContent = all ? 'QUARANTINED' : `${report.flaky.length} FLAKY`;
  quarantineBtn.textContent = all ? 'Unquarantine' : 'Quarantine All';
  quarantineBtn.disabled = !report.flaky.length || !can('admin');
  quarantineBtn.onclick = async () => {
    try {
      if (all) await api('/quarantine', { method: 'DELETE', body: { testIds: report.flaky.map((t) => t.id) } });
      else await api('/quarantine', { method: 'POST', body: { tests: report.flaky.map((t) => ({ testId: t.id, title: t.title, project: t.project, reason: `Flaky in ${report.run.id}` })) } });
      toast(all ? 'Released from quarantine' : `${report.flaky.length} test(s) quarantined; future runs skip them`, 'success');
      renderQuarantine();
    } catch (e) { toast(e.message, 'error'); }
  };
}

// ── Visual regression ──────────────────────────────────────────────
const vHeaderText = $('header p', visualSection);
const [leftPane, rightPane] = $$('.grid > div', visualSection);
const rightLabel = $('#diff-right-label');
const overlay = $('input[type="range"]', visualSection);
const flagBtn = requires(byText('button', 'Flag Regression', visualSection), 'run');
const approveBtn = requires(byText('button', 'Approve Baseline', visualSection), 'admin');

function imgOrEmpty(url, alt, extra = '') {
  return url ? `<img src="${url}" alt="${alt}" class="w-full rounded border border-outline-variant ${extra}">` : `<div class="p-gutter-md rounded bg-surface border border-outline-variant font-mono text-mono-sm text-on-surface-variant">${alt}: not captured</div>`;
}

/** The design styles these buttons as always-active; show disabled ones as disabled. */
function dimDisabled() {
  for (const b of [flagBtn, approveBtn, overlay]) {
    const off = b.disabled && !b.dataset.gated;
    b.style.opacity = off ? '0.45' : '';
    b.style.cursor = off ? 'not-allowed' : '';
  }
}

function renderVisual() {
  const list = report.visual;
  const failed = list.filter((v) => v.diff || v.actual);
  const pick = failed[visualIdx % Math.max(1, failed.length)];
  if (!list.length) {
    // Never leave the design's sample comparison on screen: it reads as a real diff.
    vHeaderText.textContent = report.run ? 'No @visual tests in this run' : 'No finished runs yet';
    const empty = '<div class="p-gutter-md rounded bg-surface border border-outline-variant font-mono text-mono-sm text-on-surface-variant">No snapshot captured</div>';
    leftPane.lastElementChild.innerHTML = empty;
    rightPane.lastElementChild.innerHTML = empty;
    rightLabel.textContent = 'NO DATA';
    overlay.disabled = true;
    flagBtn.disabled = approveBtn.disabled = true;
    dimDisabled();
    return;
  }
  overlay.disabled = false;
  if (!pick) {
    vHeaderText.textContent = `${list.length} snapshot assertion(s) · 0.0% pixel delta · all match baseline`;
    leftPane.lastElementChild.innerHTML = `<div class="font-mono text-mono-sm text-on-success-container">✓ ${list.map((v) => esc(`${v.project} · ${v.title}`)).join('<br>✓ ')}</div>`;
    rightPane.lastElementChild.innerHTML = '';
    rightLabel.textContent = 'NO DIFFS';
    approveBtn.disabled = flagBtn.disabled = true;
    dimDisabled();
    return;
  }
  dimDisabled();
  const delta = pick.message?.match(/([\d.]+)\s*%|(\d+) pixels/);
  vHeaderText.textContent = `${pick.title} · ${pick.project} · ${delta ? delta[0] + ' delta' : 'snapshot mismatch'}${failed.length > 1 ? ` · ${visualIdx % failed.length + 1}/${failed.length} (click title for next)` : ''}`;
  vHeaderText.style.cursor = failed.length > 1 ? 'pointer' : '';
  leftPane.lastElementChild.innerHTML = imgOrEmpty(pick.expected, 'Baseline');
  const labels = { baseline: 'BASELINE (expected)', actual: 'ACTUAL (this run)', diff: 'DIFF OVERLAY' };
  rightLabel.textContent = labels[diffMode];
  if (diffMode === 'diff') {
    rightPane.lastElementChild.innerHTML = `<div class="relative">${imgOrEmpty(pick.actual, 'Actual')}<img src="${pick.diff ?? ''}" alt="Diff" class="absolute inset-0 w-full rounded" style="opacity:${overlay.value / 100}"></div>`;
  } else {
    rightPane.lastElementChild.innerHTML = imgOrEmpty(diffMode === 'actual' ? pick.actual : pick.expected, labels[diffMode]);
  }
  flagBtn.disabled = false;
  flagBtn.textContent = pick.flagged ? 'Flagged ✓' : 'Flag Regression';
  approveBtn.disabled = false;
  approveBtn.onclick = async () => {
    try {
      const r = await api('/baselines/update', { method: 'POST', body: { runId: report.run.id, testIds: [pick.testId] } });
      toast(`Baseline update started (${r.id}); opening live view`, 'success');
      location.href = `../live-execution-trace/LiveExecutionTrace.html?run=${r.id}`;
    } catch (e) { toast(e.message, 'error'); }
  };
  flagBtn.onclick = async () => {
    try {
      await api(`/runs/${report.run.id}/tests/${pick.testId}/flag`, { method: 'POST', body: { flagged: !pick.flagged } });
      pick.flagged = !pick.flagged;
      renderVisual();
    } catch (e) { toast(e.message, 'error'); }
  };
}

$$('.diff-tab', visualSection).forEach((tab) => tab.addEventListener('click', () => {
  diffMode = tab.dataset.diffMode;
  $$('.diff-tab', visualSection).forEach((t) => { t.className = `diff-tab px-gutter-sm py-1 rounded-sm ${t === tab ? 'bg-surface-container-high text-on-surface' : 'text-on-surface-variant hover:text-on-surface'}`; });
  renderVisual();
}));
overlay.addEventListener('input', () => { const d = $('img[alt="Diff"]', visualSection); if (d) d.style.opacity = String(overlay.value / 100); });
vHeaderText.addEventListener('click', () => { visualIdx++; renderVisual(); });

// ── Web vitals ─────────────────────────────────────────────────────
function renderVitals() {
  const v = report.vitals;
  const rows = $$('div.flex.flex-col.gap-1', vitalsSection);
  const score = $('header span', vitalsSection);
  if (!v) {
    setBadge(score, 'NO @perf DATA', BADGE.idle);
    rows.forEach((r) => { r.querySelector('.tabular-nums').textContent = '— / —'; r.querySelector('.h-full').style.width = '0%'; });
    return;
  }
  const b = v.budgets;
  const metrics = [
    { val: v.lcp, budget: b.lcpMs, fmt: (x) => `${(x / 1000).toFixed(2)}s`, bfmt: (x) => `${(x / 1000).toFixed(1)}s` },
    { val: v.cls, budget: b.cls, fmt: (x) => x.toFixed(3), bfmt: (x) => x.toFixed(2) },
    { val: v.inp, budget: b.inpMs, fmt: (x) => `${Math.round(x)}ms`, bfmt: (x) => `${x}ms` },
    { val: v.ttfb, budget: b.ttfbMs, fmt: (x) => `${Math.round(x)}ms`, bfmt: (x) => `${x}ms` },
  ];
  let points = 0; let counted = 0;
  metrics.forEach((m, i) => {
    const row = rows[i];
    const text = row.querySelector('.tabular-nums');
    const bar = row.querySelector('.h-full');
    if (m.val == null) { text.textContent = `n/a / ${m.bfmt(m.budget)}`; bar.style.width = '0%'; return; }
    const ratio = m.val / m.budget;
    const ok = ratio <= 1;
    counted++; points += ok ? Math.max(0, 1 - ratio * 0.3) : Math.max(0, 1 - ratio * 0.6);
    text.textContent = `${m.fmt(m.val)} / ${m.bfmt(m.budget)}`;
    text.className = `${ok ? 'text-on-success-container' : ratio <= 1.25 ? 'text-on-warning-container' : 'text-on-error-container'} tabular-nums`;
    bar.style.width = `${Math.min(100, Math.round(ratio * 100))}%`;
    bar.className = `h-full rounded-sm ${ok ? 'bg-success' : ratio <= 1.25 ? 'bg-warning' : 'bg-error'}`;
  });
  const s = counted ? Math.round((points / counted) * 100) : 0;
  setBadge(score, `SCORE ${s}`, s >= 90 ? BADGE.pass : s >= 50 ? BADGE.flaky : BADGE.fail);
  $('header p', vitalsSection).textContent = `Worst value across ${v.samples} lab sample(s) vs budgets`;
}

// ── WCAG table + drawer ────────────────────────────────────────────
const SEV = { critical: BADGE.fail, serious: BADGE.flaky, moderate: BADGE.info, minor: BADGE.idle };
function renderA11y() {
  const rules = report.a11y;
  const nodes = rules.reduce((s, r) => s + r.nodes.length, 0);
  $('div.flex.items-center.justify-between > span', a11ySection).textContent = rules.length
    ? `${rules.length} rule${rules.length === 1 ? '' : 's'} · ${nodes} node${nodes === 1 ? '' : 's'} affected`
    : `${report.a11yAudits} audit(s) · 0 violations`;
  $('tbody', a11ySection).innerHTML = rules.length ? rules.map((r) => `
    <tr class="hover:bg-surface-container-high/50">
      <td class="px-gutter-lg py-gutter-md"><span class="px-gutter-sm py-0.5 rounded-sm ${SEV[r.impact] ?? BADGE.idle} font-mono text-mono-sm">${esc((r.impact ?? 'n/a').toUpperCase())}</span></td>
      <td class="px-gutter-lg py-gutter-md font-mono text-mono-sm text-on-surface">${esc(r.id)}</td>
      <td class="px-gutter-lg py-gutter-md font-mono text-mono-sm text-on-surface-variant">${esc(r.nodes[0]?.target ?? '')}</td>
      <td class="px-gutter-lg py-gutter-md font-mono text-mono-sm text-on-surface-variant">${esc(r.routes.join(', '))}</td>
      <td class="px-gutter-lg py-gutter-md font-mono text-mono-sm text-on-surface text-right tabular-nums">${r.nodes.length}</td>
      <td class="px-gutter-lg py-gutter-md text-right"><button type="button" data-wcag-id="${esc(r.id)}" class="wcag-inspect font-label text-label-md text-secondary hover:underline">Inspect</button></td>
    </tr>`).join('')
    : `<tr><td colspan="6" class="px-gutter-lg py-gutter-md font-body text-body-sm text-on-surface-variant">${report.a11yAudits ? 'No WCAG 2.1 AA violations detected.' : 'No @a11y tests in this run.'}</td></tr>`;
}

const drawer = $('#wcag-drawer');
document.addEventListener('click', (e) => {
  const btn = e.target.closest('.wcag-inspect');
  if (!btn || !report) return;
  const r = report.a11y.find((x) => x.id === btn.dataset.wcagId);
  if (!r) return;
  const sev = $('#drawer-severity');
  sev.textContent = (r.impact ?? 'n/a').toUpperCase();
  sev.className = `self-start px-gutter-sm py-0.5 rounded-sm ${SEV[r.impact] ?? BADGE.idle} font-mono text-mono-sm`;
  $('#drawer-rule').textContent = r.id;
  $('#drawer-route').textContent = `${r.routes.join(', ')} · ${r.nodes.length} node${r.nodes.length === 1 ? '' : 's'} affected · ${r.projects.join(', ')}`;
  $('#drawer-selector').textContent = r.nodes.map((n) => `${n.route}  ${n.target}`).join('\n');
  $('#drawer-snippet').textContent = r.nodes.slice(0, 5).map((n) => n.html).join('\n\n');
  $('#drawer-fix').innerHTML = `${esc(r.help)}. ${esc(r.nodes[0]?.failureSummary ?? '')} <a class="text-secondary hover:underline" href="${esc(r.helpUrl)}" target="_blank" rel="noopener">Rule docs</a>`;
  drawer.hidden = false;
});
$('#drawer-close').addEventListener('click', () => { drawer.hidden = true; });
$('#drawer-done').addEventListener('click', () => { drawer.hidden = true; toast('Violation acknowledged for this review'); });

realCard.addEventListener('click', () => {
  if (!report?.realFailures.length) return;
  modal({
    title: 'Real failures (deterministic)',
    subtitle: 'Failed on every attempt; error signatures compared by the flaky classifier.',
    fields: [],
    submitLabel: 'Open live trace',
    extra: `<div class="flex flex-col gap-gutter-xs font-mono text-mono-sm">${report.realFailures.map((t) => `<a class="p-gutter-sm rounded bg-surface-container-low border border-error/40 text-on-error-container hover:border-error" href="../live-execution-trace/LiveExecutionTrace.html?run=${esc(report.run.id)}&test=${esc(t.id)}">[${esc(t.project)}] ${esc(t.title)} · ${esc(t.classification)}<br><span class="text-on-surface-variant">${esc(t.error ?? '')}</span></a>`).join('')}</div>`,
  }).then((v) => { if (v) location.href = `../live-execution-trace/LiveExecutionTrace.html?run=${report.run.id}`; });
});
realCard.addEventListener('keydown', (e) => {
  if (!report?.realFailures.length || (e.key !== 'Enter' && e.key !== ' ')) return;
  e.preventDefault();
  realCard.click();
});

/** Shown when no run has finished: zeroes every card instead of leaving the design's sample numbers. */
const EMPTY_REPORT = { run: null, realFailures: [], flaky: [], coverage: [], visual: [], vitals: null, a11y: [], a11yAudits: 0, maxRetries: 0 };

async function init() {
  hydrateShell();
  let id = qs('run');
  if (!id) id = (await api('/runs/latest?finished=1').catch(() => null))?.id;
  if (!id) {
    report = EMPTY_REPORT;
    renderCards();
    renderVisual();
    renderVitals();
    renderA11y();
    quarantineBadge.textContent = '0 FLAKY';
    quarantineBtn.disabled = true;
    return;
  }
  report = await api(`/runs/${encodeURIComponent(id)}/report`);
  history.replaceState(null, '', `?run=${id}`);
  renderCards();
  if (report.run.request?.explore) mountFindings({ headerRight, runId: id, onFile: fileBug }).catch(() => {});
  renderQuarantine();
  renderVisual();
  renderVitals();
  renderA11y();
  if (report.run.status === 'running') toast('Run still in progress; numbers are partial.');
  void fmtMs;
}

init().catch((e) => toast(e.message, 'error'));
