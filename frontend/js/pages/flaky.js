// Flaky tests: cases whose outcome changes without code changes (retried passes, pass/fail flips) across recent runs.
// Quarantine tags a case @quarantine: it keeps running when selected explicitly but no longer gates regular runs.
import { $, api, html, icon, render, on, busy, empty, badge, raw } from '../lib.js';
import { pp, can } from '../state.js';

const DOT = { passed: 'var(--success)', failed: 'var(--error)', flaky: 'var(--warning)', skipped: 'var(--outline)' };

export default async function flaky(root, ctx) {
  ctx.fill();
  let data = await api(pp('/flaky'));

  render(root, html`${ctx.head('Flaky tests', 'Scenarios that pass and fail without code changes. Fix the cause, or quarantine them so they stop blocking runs while you do.')}
    <div class="row gap-md" data-kpis style="margin-bottom:12px"></div>
    <section class="card grow"><div class="card-body flush scroll grow" data-table></div>
      <div class="card-foot"><span class="muted body-sm grow">Score = (retried passes + pass/fail flips) ÷ runs, over the last 20 results. Quarantined cases are skipped unless picked by id.</span>
        <span class="row gap-sm label-md muted">${Object.entries(DOT).map(([k, c]) => html`<span class="row gap-xs"><span class="dot" style="background:${c}"></span>${k}</span>`)}</span></div></section>`);

  const draw = () => {
    const rs = data.rows;
    const k = (l, v, c = '') => html`<div class="card kpi grow"><span class="label">${l}</span><span class="value ${c}">${v}</span></div>`;
    render($('[data-kpis]', root), html`${k('Flaky cases', rs.filter((r) => r.score > 0).length, rs.length ? 'warn' : '')}${k('High (score ≥ 0.3)', rs.filter((r) => r.score >= 0.3).length, rs.some((r) => r.score >= 0.3) ? 'err' : '')}${k('Quarantined', data.quarantined)}`);
    render($('[data-table]', root), rs.length ? html`<table class="table"><thead><tr><th>Case</th><th class="num">Score</th><th class="num">Runs</th><th class="num">Flaky</th><th class="num">Flips</th><th class="num">Failed</th><th>History (oldest → newest)</th><th></th></tr></thead><tbody>
      ${rs.map((r) => html`<tr><td><a class="mono-sm" href="#/repository?id=${r.tcId}">${r.tcId}</a> <span class="body-sm">${r.title}</span> ${r.quarantined ? badge('quarantined', 'flaky') : ''}</td>
        <td class="num"><b class="${r.score >= 0.3 ? 'err' : r.score > 0 ? 'warn' : ''}">${r.score.toFixed(2)}</b></td><td class="num">${r.runs}</td><td class="num">${r.flaky}</td><td class="num">${r.flips}</td><td class="num">${r.failed}</td>
        <td>${raw(`<span class="row" style="gap:3px" role="img" aria-label="${r.history.join(', ')}">${r.history.map((o) => `<span title="${o}" style="width:8px;height:14px;border-radius:2px;background:${DOT[o] ?? 'var(--outline)'}"></span>`).join('')}</span>`)}</td>
        <td class="num">${can('run') ? html`<button class="btn sm ${r.quarantined ? '' : 'ghost'}" data-q="${r.tcId}" data-on="${!r.quarantined}">${icon(r.quarantined ? 'lock_open' : 'lock', 'sm')} ${r.quarantined ? 'Release' : 'Quarantine'}</button>` : ''}</td></tr>`)}</tbody></table>`
      : empty('verified', 'No flaky tests', 'Nothing has flipped between pass and fail in recent Cucumber runs.'));
  };
  draw();
  on(root, 'click', '[data-q]', (_e, b) => busy(b, async () => {
    await api(pp(`/testcases/${b.dataset.q}/quarantine`), { method: 'POST', body: { on: b.dataset.on === 'true' } });
    data = await api(pp('/flaky'));
    draw();
  }, b.dataset.on === 'true' ? 'Quarantined' : 'Released'));
}
