import { $, $$, api, BADGE, byText, esc, fmtMs, hydrateShell, onMessage, qs, runBadge, setBadge, requires, subscribe, testDot, toast, traceViewerUrl } from './core.js';

// ── Locate design regions ───────────────────────────────────────────
const header = $('main > header');
const statusBadge = $('h1', header).nextElementSibling;
const workerBadge = $$('span', header.lastElementChild)[0];
const abortBtn = requires(byText('button', 'Abort Run', header), 'run');
const [streamPane, timelinePane] = $$('main .grid > section');
const urlText = $$('span', streamPane.firstElementChild.firstElementChild).pop();
const timestamp = $('#trace-timestamp');
const frameHost = streamPane.children[1];
const scrubber = $('#trace-scrubber');
const readout = $('#scrubber-readout');
const timelineCount = $('header span', timelinePane);
const timelineList = timelinePane.querySelector('div.flex.flex-col');
const logsSection = $$('main section').find((s) => s.querySelector('.log-tab'));
const logTabs = $$('.log-tab', logsSection);
const errorCount = logsSection.firstElementChild.lastElementChild;
const logList = logsSection.children[1];

timelineList.classList.add('max-h-[520px]', 'overflow-y-auto', 'pr-1');
logList.classList.add('max-h-[360px]', 'overflow-y-auto');

// ── State ──────────────────────────────────────────────────────────
let run = null;
let focusId = null;
let followLive = true;
let selectedStep = null;
let filter = 'all';
const frames = new Map();
let renderQueued = false;

const lastAttempt = (t) => t?.attempts?.[t.attempts.length - 1];
const queue = () => { if (!renderQueued) { renderQueued = true; requestAnimationFrame(() => { renderQueued = false; render(); }); } };

// ── Event application (mirrors the server's run model) ─────────────
function apply(ev) {
  if (!run) return;
  const t = run.tests[ev.testId];
  const attempt = (retry) => t?.attempts.find((a) => a.retry === retry);
  switch (ev.type) {
    case 'run:started': run.status = 'running'; run.startedAt = ev.startedAt; break;
    case 'run:begin':
      run.total = ev.total;
      for (const m of ev.tests) run.tests[m.id] ??= { ...m, attempts: [], annotations: [] };
      break;
    case 'test:begin':
      if (!t) break;
      t.state = 'running';
      t.attempts.push({ retry: ev.retry, startTime: ev.startTime, workerIndex: ev.workerIndex, steps: [], errors: [], attachments: [], logs: [] });
      if (followLive) { focusId = t.id; selectedStep = null; }
      break;
    case 'step:begin': attempt(ev.retry)?.steps.push({ id: ev.stepId, parentId: ev.parentStepId, title: ev.title, category: ev.category, startTime: ev.startTime }); break;
    case 'step:end': {
      const s = attempt(ev.retry)?.steps.find((x) => x.id === ev.stepId);
      if (s) { s.duration = ev.duration; if (ev.error) s.error = ev.error; }
      break;
    }
    case 'test:end': {
      if (!t) break;
      const a = attempt(ev.retry);
      if (a) { a.status = ev.status; a.duration = ev.duration; a.errors = ev.errors ?? []; a.attachments = ev.attachments ?? []; }
      t.status = ev.status; t.outcome = ev.outcome;
      t.state = ev.willRetry ? 'retrying' : 'done';
      if (!ev.willRetry) t.classification = ev.classification;
      break;
    }
    case 'live:frame': frames.set(ev.testId, ev); if (ev.testId === focusId) renderFrame(); return;
    case 'live:console': case 'live:network': case 'live:pageerror': {
      const a = attempt(ev.retry ?? 0);
      a?.logs.push({ kind: ev.type.slice(5), ts: ev.ts, level: ev.level, text: ev.text, method: ev.method, url: ev.url, status: ev.status, ms: ev.ms, failure: ev.failure });
      break;
    }
    case 'run:finished':
      Object.assign(run, { status: ev.status, durationMs: ev.durationMs, counts: ev.counts, reportUrl: ev.reportUrl });
      if (followLive) focusId = firstFailure()?.id ?? focusId;
      toast(`Run ${run.id} finished: ${ev.status.toUpperCase()}`, ev.status === 'passed' ? 'success' : ev.status === 'failed' ? 'error' : 'info');
      break;
  }
  recount();
  queue();
}

function recount() {
  const c = { passed: 0, failed: 0, flaky: 0, skipped: 0, running: 0 };
  for (const t of Object.values(run.tests)) {
    if (t.state === 'running' || t.state === 'retrying') c.running++;
    else if (t.state !== 'done') continue;
    else if (t.outcome === 'flaky') c.flaky++;
    else if (t.status === 'skipped') c.skipped++;
    else if (t.status !== 'passed') c.failed++;
    else c.passed++;
  }
  run.counts = c;
}

const firstFailure = () => Object.values(run.tests).find((t) => t.state === 'done' && t.status !== 'passed' && t.status !== 'skipped');

// ── Rendering ──────────────────────────────────────────────────────
function render() {
  if (!run) return;
  const focus = run.tests[focusId];
  const b = runBadge(run);
  const failingStep = focus && lastAttempt(focus)?.steps.findIndex((s) => s.error);
  setBadge(statusBadge, `${run.id} · ${focus && failingStep >= 0 ? `STEP ${failingStep + 1} FAILED` : b.text}`, b.cls);
  const a = lastAttempt(focus);
  workerBadge.textContent = focus ? `${focus.project} · pw-worker-${String((a?.workerIndex ?? 0) + 1).padStart(2, '0')}` : `${run.env.name} · ${run.workers} workers`;
  abortBtn.disabled = !['running', 'queued'].includes(run.status);
  abortBtn.classList.toggle('opacity-50', abortBtn.disabled);
  urlText.textContent = frames.get(focusId)?.url ?? run.env.baseURL;
  renderTimeline();
  renderFrame();
  renderLogs();
}

function stepRow(s, i, isSel) {
  const err = !!s.error;
  const dot = err ? 'bg-error' : s.duration == null ? 'bg-secondary' : 'bg-success';
  const base = err
    ? `trace-step w-full text-left p-gutter-sm rounded bg-error-container/40 border ${isSel ? 'border-error' : 'border-error/40'} flex flex-col gap-1 transition-colors duration-state-change`
    : `trace-step w-full text-left p-gutter-sm rounded ${isSel ? 'bg-surface-container-high border-primary' : 'bg-surface-container-low border-outline-variant hover:border-outline'} border flex items-center justify-between transition-colors duration-state-change`;
  const inner = `<span class="flex items-center gap-gutter-sm truncate ${err ? 'text-on-error-container' : ''}" style="padding-left:${s.depth * 12}px"><span class="w-2 h-2 rounded-full ${dot} shrink-0"></span><span class="truncate">${esc(s.title)}</span></span><span class="${err ? 'text-on-error-container' : 'text-on-surface-variant'} tabular-nums">${s.duration == null ? '…' : fmtMs(s.duration)}</span>`;
  return err
    ? `<button type="button" data-step="${i}" class="${base}"><div class="flex items-center justify-between w-full">${inner}</div><span class="text-on-error-container pl-4 whitespace-pre-wrap">${esc(s.error.message.split('\n').slice(0, 3).join('\n'))}</span></button>`
    : `<button type="button" data-step="${i}" class="${base}">${inner}</button>`;
}

function visibleSteps(t) {
  const steps = lastAttempt(t)?.steps ?? [];
  const depth = new Map();
  return steps.map((s) => {
    const d = s.parentId ? (depth.get(s.parentId) ?? 0) + 1 : 0;
    depth.set(s.id, d);
    return { ...s, depth: d };
  });
}

function renderTimeline() {
  const tests = Object.values(run.tests).sort((x, y) => (lastAttempt(x)?.startTime ?? Infinity) - (lastAttempt(y)?.startTime ?? Infinity));
  const focus = run.tests[focusId];
  const steps = focus ? visibleSteps(focus) : [];
  timelineCount.textContent = focus ? `${steps.length} actions` : `${run.total || tests.length} tests`;
  const rows = tests.map((t) => {
    const isFocus = t.id === focusId;
    const a = lastAttempt(t);
    const trace = a?.attachments?.find((x) => x.name === 'trace' && x.url);
    const retry = t.attempts.length > 1 ? ` · retry ${t.attempts.length - 1}` : '';
    const head = `<button type="button" data-test="${esc(t.id)}" class="w-full text-left p-gutter-sm rounded ${isFocus ? 'bg-surface-container-high border-primary' : 'bg-surface-container border-outline-variant hover:border-outline'} border flex items-center justify-between gap-gutter-sm transition-colors duration-state-change">
        <span class="flex items-center gap-gutter-sm min-w-0"><span class="w-2 h-2 rounded-full ${testDot(t)} shrink-0"></span><span class="truncate text-on-surface">${esc(t.title)}</span></span>
        <span class="shrink-0 text-on-surface-variant tabular-nums">${esc(t.project)}${retry}${t.state === 'done' ? ' · ' + fmtMs(a?.duration) : ''}</span>
      </button>`;
    const links = isFocus && trace
      ? `<div class="flex items-center gap-gutter-md pl-gutter-sm py-1"><a class="font-label text-label-md text-secondary hover:underline" href="${esc(traceViewerUrl(trace.url))}" target="_blank" rel="noopener">Inspect Trace</a><a class="font-label text-label-md text-secondary hover:underline" href="${esc(trace.url)}" download>Download trace.zip</a>${run.reportUrl ? `<a class="font-label text-label-md text-secondary hover:underline" href="${esc(run.reportUrl)}" target="_blank" rel="noopener">HTML report</a>` : ''}</div>`
      : '';
    const body = isFocus ? `<div class="flex flex-col gap-gutter-xs pl-gutter-md">${steps.map((s, i) => stepRow(s, i, selectedStep === i)).join('') || '<span class="text-on-surface-variant px-gutter-sm">Waiting for actions…</span>'}</div>` : '';
    return head + links + body;
  });
  timelineList.innerHTML = rows.join('') || '<span class="text-on-surface-variant px-gutter-sm">Waiting for Playwright to list tests…</span>';
  scrubber.max = String(Math.max(1, steps.length));
  scrubber.value = String(selectedStep == null ? steps.length : selectedStep + 1);
  const a = lastAttempt(focus);
  const total = a?.duration ?? (a ? Date.now() - a.startTime : 0);
  const at = selectedStep != null && steps[selectedStep] ? steps[selectedStep].startTime - a.startTime : total;
  readout.textContent = `${(at / 1000).toFixed(2)}s / ${(total / 1000).toFixed(2)}s`;
}

function renderFrame() {
  const focus = run?.tests[focusId];
  const a = lastAttempt(focus);
  const shot = a?.attachments?.filter((x) => x.contentType?.startsWith('image/') && x.url).pop();
  const live = frames.get(focusId);
  let html;
  if (focus && focus.state !== 'done' && live) html = `<img alt="Live browser stream: ${esc(focus.title)}" class="max-w-full rounded-md border border-outline-variant" src="data:image/jpeg;base64,${live.data}">`;
  else if (shot) html = `<a href="${esc(shot.url)}" target="_blank" rel="noopener"><img alt="${esc(shot.name)}" class="max-w-full rounded-md border border-error" src="${esc(shot.url)}"></a>`;
  else if (live) html = `<img alt="Last frame" class="max-w-full rounded-md border border-outline-variant" src="data:image/jpeg;base64,${live.data}">`;
  else html = `<div class="font-mono text-mono-sm text-on-surface-variant text-center">${focus ? (focus.state === 'done' ? 'No screenshot captured (passed tests keep none; Chromium streams frames while running)' : 'Waiting for browser frames…') : 'Select a test'}</div>`;
  if (frameHost.dataset.sig !== html.length + (live?.ts ?? '') + (shot?.url ?? '')) {
    frameHost.innerHTML = html;
    frameHost.dataset.sig = html.length + (live?.ts ?? '') + (shot?.url ?? '');
  }
  timestamp.textContent = live ? `${live.width}×${live.height} · ${new Date(live.ts).toLocaleTimeString()}` : focus ? focus.project : '';
}

function logRow(l) {
  const t = new Date(l.ts).toISOString().slice(14, 22).replace('.', ':').slice(0, 8);
  if (l.kind === 'network') {
    const bad = l.status == null || l.status >= 400;
    const badge = bad ? 'bg-error-container' : l.status >= 300 ? 'text-on-secondary-container bg-secondary-container' : 'text-on-success-container bg-success-container';
    return `<div class="log-row flex items-center gap-gutter-md ${bad ? 'text-on-error-container bg-error-container/30' : 'text-on-surface-variant'} px-gutter-sm py-1 rounded-sm"><span class="tabular-nums">${t}</span><span class="${badge} px-1.5 rounded-sm">${l.status ?? 'ERR'}</span><span class="truncate">${esc(l.method)} ${esc(l.url)}${l.failure ? ' — ' + esc(l.failure) : ''}</span><span class="ml-auto tabular-nums">${l.ms == null ? '' : fmtMs(l.ms)}</span></div>`;
  }
  const isErr = l.kind === 'pageerror' || l.level === 'error' || l.kind === 'stderr';
  const label = l.kind === 'pageerror' ? 'EXC' : l.kind === 'console' ? (l.level ?? 'log').toUpperCase().slice(0, 4) : 'OUT';
  return `<div class="log-row flex items-center gap-gutter-md ${isErr ? 'text-on-error-container bg-error-container/30' : 'text-on-surface-variant'} px-gutter-sm py-1 rounded-sm"><span class="tabular-nums">${t}</span><span class="${isErr ? 'bg-error-container' : 'text-on-secondary-container bg-secondary-container'} px-1.5 rounded-sm">${label}</span><span class="whitespace-pre-wrap break-all">${esc(l.text)}</span></div>`;
}

function renderLogs() {
  const focus = run.tests[focusId];
  const a = lastAttempt(focus);
  let logs = a?.logs ?? [];
  const isErr = (l) => l.kind === 'pageerror' || l.level === 'error' || l.kind === 'stderr' || (l.kind === 'network' && (l.status == null || l.status >= 400));
  const errs = logs.filter(isErr).length;
  errorCount.textContent = `${errs} error${errs === 1 ? '' : 's'}`;
  errorCount.className = `font-mono text-mono-sm px-1.5 py-0.5 rounded-sm tabular-nums ${errs ? BADGE.fail : BADGE.idle}`;
  if (filter === 'error') logs = logs.filter(isErr);
  if (filter === 'step' && selectedStep != null) {
    const steps = visibleSteps(focus);
    const s = steps[selectedStep];
    const end = s?.duration != null ? s.startTime + s.duration : (steps[selectedStep + 1]?.startTime ?? Infinity);
    logs = logs.filter((l) => s && l.ts >= s.startTime - 50 && l.ts <= end + 50);
  }
  const errorsBlock = (a?.errors ?? []).map((e) => `<div class="log-row text-on-error-container bg-error-container/30 px-gutter-sm py-1 rounded-sm whitespace-pre-wrap">${esc(e.message)}${e.snippet ? '\n\n' + esc(e.snippet) : ''}</div>`).join('');
  logList.innerHTML = (filter !== 'step' ? errorsBlock : '') + (logs.map(logRow).join('') || (errorsBlock ? '' : `<div class="text-on-surface-variant px-gutter-sm py-1">${focus ? 'No console or network entries for this selection.' : 'Runner output appears here.'}</div>`));
}

// ── Interactions ───────────────────────────────────────────────────
timelineList.addEventListener('click', (e) => {
  const testBtn = e.target.closest('[data-test]');
  const stepBtn = e.target.closest('[data-step]');
  if (testBtn) { focusId = testBtn.dataset.test; followLive = false; selectedStep = null; render(); }
  else if (stepBtn) { selectedStep = Number(stepBtn.dataset.step); followLive = false; render(); }
});
scrubber.addEventListener('input', () => { selectedStep = Number(scrubber.value) - 1; followLive = false; render(); });
logTabs.forEach((tab) => tab.addEventListener('click', () => {
  filter = tab.dataset.logFilter;
  logTabs.forEach((t) => { t.className = 'log-tab font-label text-label-md pb-1 ' + (t === tab ? 'text-on-surface border-b-2 border-primary' : 'text-on-surface-variant hover:text-on-surface'); });
  renderLogs();
}));
abortBtn.addEventListener('click', async () => {
  if (!run) return;
  try { await api(`/runs/${run.id}/abort`, { method: 'POST' }); toast(`Abort requested for ${run.id}`); } catch (err) { toast(err.message, 'error'); }
});

onMessage((msg) => { if (msg.channel === 'run' && run && msg.runId === run.id) apply(msg.event); });

async function init() {
  hydrateShell();
  let id = qs('run');
  if (!id) {
    const list = await api('/runs?limit=20').catch(() => []);
    id = (list.find((r) => r.status === 'running') ?? list[0])?.id;
  }
  if (!id) {
    // Clear every piece of the design's sample run, so nothing reads as a real run or error.
    statusBadge.textContent = 'No runs yet';
    workerBadge.textContent = 'idle';
    urlText.textContent = 'no target';
    timestamp.textContent = '';
    timelineCount.textContent = '0 actions';
    errorCount.textContent = '0 errors';
    errorCount.className = 'font-mono text-mono-sm text-on-surface-variant tabular-nums';
    readout.textContent = '0.00s / 0.00s';
    scrubber.disabled = true;
    abortBtn.disabled = true;
    timelineList.innerHTML = '<a href="../test-matrix-runner/TestMatrixRunner.html" class="font-label text-label-md text-secondary hover:underline px-gutter-sm">Start a run from the Test Matrix</a>';
    frameHost.innerHTML = '<p class="m-auto p-gutter-lg font-mono text-mono-sm text-on-surface-variant">No run selected</p>';
    logList.innerHTML = '<p class="px-gutter-lg py-gutter-md font-body text-body-sm text-on-surface-variant">No console or network entries.</p>';
    return;
  }
  subscribe(id);
  run = await api(`/runs/${encodeURIComponent(id)}`);
  const running = Object.values(run.tests).filter((t) => t.state === 'running');
  focusId = running.pop()?.id ?? firstFailure()?.id ?? Object.keys(run.tests)[0] ?? null;
  if (qs('test')) { focusId = qs('test'); followLive = false; }
  for (const t of Object.values(run.tests)) {
    if (t.state !== 'done') {
      const f = await api(`/runs/${run.id}/tests/${t.id}/frame`).catch(() => null);
      if (f) frames.set(t.id, f);
    }
  }
  history.replaceState(null, '', `?run=${run.id}`);
  render();
}

init().catch((e) => toast(e.message, 'error'));
