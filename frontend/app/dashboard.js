import { $, $$, api, BADGE, esc, fmtMs, hydrateShell, onMessage, runBadge, setBadge, toast } from './core.js';

const kpis = $$('section[aria-label="Suite health KPIs"] article');
const kpi = (i) => ({ badge: $('header span', kpis[i]), value: $('p.text-headline-lg', kpis[i]), sub: $$('p', kpis[i])[1] });
const svg = $('svg[aria-label="14-day test execution trend"]');
const workersCard = $$('article').find((a) => a.querySelector('h2')?.textContent.trim() === 'Active Worker Nodes');
const workerList = workersCard.querySelector('div.flex.flex-col');
const workerRegion = $('header span', workersCard);
const tbody = $('table tbody');

function renderKpis(s) {
  const pr = kpi(0);
  pr.value.textContent = s.passRate.pct == null ? '—' : `${s.passRate.pct.toFixed(1)}%`;
  pr.sub.textContent = `${s.passRate.ok.toLocaleString()} / ${s.passRate.ran.toLocaleString()}`;
  const d = s.passRate.deltaPct;
  setBadge(pr.badge, d == null ? 'NEW' : `${d >= 0 ? '+' : ''}${d.toFixed(1)}%`, d == null ? BADGE.idle : d >= 0 ? BADGE.pass : BADGE.fail);

  const fl = kpi(1);
  fl.value.textContent = String(s.failures.total);
  fl.sub.textContent = `${s.failures.flaky} flaky retries`;
  setBadge(fl.badge, `${s.failures.real} REAL`, s.failures.real ? BADGE.fail : BADGE.pass);

  const du = kpi(2);
  du.value.textContent = fmtMs(s.duration.avgMs);
  du.sub.textContent = s.duration.shards > 1 ? `${s.duration.shards}x sharded` : 'single shard';
  const dd = s.duration.deltaMs;
  setBadge(du.badge, dd == null ? '7d avg' : `${dd <= 0 ? '-' : '+'}${fmtMs(Math.abs(dd))}`, dd == null ? BADGE.idle : dd <= 0 ? BADGE.pass : BADGE.flaky);

  const wk = kpi(3);
  wk.value.textContent = `${s.workers.busy} / ${s.workers.capacity}`;
  wk.sub.textContent = `${s.workers.queued} queued run${s.workers.queued === 1 ? '' : 's'}`;
  setBadge(wk.badge, `${Math.round((s.workers.busy / Math.max(1, s.workers.capacity)) * 100)}% LOAD`, BADGE.info);
}

/** Redraws the stacked bars with the exact geometry of the Stitch chart (700×200, baseline y=155). */
function renderTrend(trend) {
  const max = Math.max(1, ...trend.map((d) => d.passed + d.flaky + d.failed));
  const scale = 135 / max;
  const grid = $$('line', svg).map((l) => l.outerHTML).join('');
  const bars = trend.map((d, i) => {
    const x = 12 + i * 49;
    const hp = d.passed * scale; const hf = d.flaky * scale; const he = d.failed * scale;
    const yp = 155 - hp; const yf = yp - hf; const ye = yf - he;
    const today = i === trend.length - 1;
    return `<g transform="translate(${x},0)"><title>${d.date}: ${d.passed} passed, ${d.flaky} flaky, ${d.failed} failed</title>
      ${hp ? `<rect x="0" y="${yp}" width="28" height="${hp}" rx="2" fill="#10B981"></rect>` : ''}
      ${hf ? `<rect x="0" y="${yf}" width="28" height="${hf}" rx="1" fill="#F59E0B"></rect>` : ''}
      ${he ? `<rect x="0" y="${ye}" width="28" height="${he}" rx="1" fill="#FB7185"></rect>` : ''}
      ${!hp && !hf && !he ? `<rect x="0" y="153" width="28" height="2" rx="1" fill="#1E293B"></rect>` : ''}
      <text x="14" y="176" text-anchor="middle" fill="${today ? '#F8FAFC' : '#94A3B8'}" font-size="10" font-family="Red Hat Mono">${d.label}</text></g>`;
  }).join('');
  svg.innerHTML = grid + bars;
}

function renderWorkers(s) {
  workerRegion.textContent = 'local';
  const nodes = s.workers.nodes;
  const busy = nodes.map((n) => `
    <div class="p-gutter-md rounded bg-surface-container-low border border-outline-variant flex items-center justify-between gap-gutter-sm">
      <div class="flex flex-col min-w-0">
        <span class="font-mono text-mono-sm text-on-surface truncate">pw-worker-${String(n.worker + 1).padStart(2, '0')}</span>
        <span class="font-mono text-mono-sm text-on-surface-variant truncate">${esc(n.project)} · ${esc(n.file)}</span>
      </div>
      <a href="../live-execution-trace/LiveExecutionTrace.html?run=${esc(n.runId)}" class="px-gutter-sm py-0.5 rounded-sm ${BADGE.pass} font-mono text-mono-sm tabular-nums">BUSY</a>
    </div>`);
  const idle = Math.max(0, Math.min(4, s.workers.capacity) - nodes.length);
  for (let i = 0; i < idle; i++) busy.push(`
    <div class="p-gutter-md rounded bg-surface-container-low border border-outline-variant flex items-center justify-between gap-gutter-sm">
      <div class="flex flex-col min-w-0">
        <span class="font-mono text-mono-sm text-on-surface truncate">pw-slot-${String(nodes.length + i + 1).padStart(2, '0')}</span>
        <span class="font-mono text-mono-sm text-on-surface-variant truncate">Standby · Warm pool</span>
      </div>
      <span class="px-gutter-sm py-0.5 rounded-sm ${BADGE.idle} font-mono text-mono-sm tabular-nums">IDLE</span>
    </div>`);
  workerList.innerHTML = busy.join('');
}

function renderRuns(list) {
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="px-gutter-lg py-gutter-md font-body text-body-sm text-on-surface-variant">No runs yet. <a class="text-secondary hover:underline" href="../test-matrix-runner/TestMatrixRunner.html">Start a matrix run</a>.</td></tr>`;
    return;
  }
  tbody.innerHTML = list.map((r) => {
    const b = runBadge(r);
    const live = r.status === 'running' || r.status === 'queued' || r.status === 'failed';
    const link = live
      ? `<a href="../live-execution-trace/LiveExecutionTrace.html?run=${esc(r.id)}" class="font-label text-label-md text-secondary hover:underline">Inspect Trace</a>`
      : `<a href="../reports-coverage/ReportsCoverage.html?run=${esc(r.id)}" class="font-label text-label-md text-secondary hover:underline">View Report</a>`;
    return `<tr class="hover:bg-surface-container-high/50 transition-colors duration-state-change">
      <td class="px-gutter-lg py-gutter-md font-mono text-mono-sm text-on-surface">${esc(r.id)}</td>
      <td class="px-gutter-lg py-gutter-md font-body text-body-sm text-on-surface">${esc(r.label)} · ${r.projects.length} target${r.projects.length === 1 ? '' : 's'}</td>
      <td class="px-gutter-lg py-gutter-md font-mono text-mono-sm text-on-surface-variant">${esc(r.trigger)}</td>
      <td class="px-gutter-lg py-gutter-md font-mono text-mono-sm text-on-surface-variant">${esc(r.env.name)}</td>
      <td class="px-gutter-lg py-gutter-md"><span class="inline-flex items-center gap-1.5 px-gutter-sm py-0.5 rounded-sm ${b.cls} font-mono text-mono-sm">${esc(b.text)}</span></td>
      <td class="px-gutter-lg py-gutter-md font-mono text-mono-sm text-on-surface-variant text-right tabular-nums">${fmtMs(r.durationMs)}</td>
      <td class="px-gutter-lg py-gutter-md text-right">${link}</td></tr>`;
  }).join('');
}

async function refresh() {
  try {
    const s = await api('/stats');
    renderKpis(s);
    renderTrend(s.trend);
    renderWorkers(s);
    renderRuns(s.recentRuns);
  } catch (e) {
    toast(`Dashboard: ${e.message}`, 'error');
  }
}

let t;
onMessage((msg) => {
  if (msg.channel === 'global' && msg.event.type === 'run:summary') { clearTimeout(t); t = setTimeout(refresh, 500); }
});
hydrateShell();
refresh();
