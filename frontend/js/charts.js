// Minimal SVG charts following the dataviz rules: thin marks, 2px gaps between stacked segments,
// 4px rounded data-ends, recessive axes, legend + per-mark hover tooltip, data table fallback.
import { esc } from './lib.js';

export const STATUS_SERIES = [
  { key: 'passed', label: 'Passed', color: 'var(--success)' },
  { key: 'flaky', label: 'Flaky', color: 'var(--warning)' },
  { key: 'failed', label: 'Failed', color: 'var(--error)' },
];

/** Stacked columns. rows: [{ label, date?, [key]: number }]. Returns an HTML string; call wireTooltips(container) after inserting. */
export function stackedColumns(rows, series = STATUS_SERIES, { height = 150, title = 'Results per day' } = {}) {
  const W = 600, H = height, padL = 32, padB = 18, padT = 6;
  const max = Math.max(1, ...rows.map((r) => series.reduce((s, x) => s + (r[x.key] || 0), 0)));
  const nice = niceMax(max);
  const plotW = W - padL, plotH = H - padB - padT;
  const step = plotW / rows.length, bw = Math.max(4, Math.min(28, step * 0.6));
  const y = (v) => (v / nice) * plotH;
  const grid = [0, 0.5, 1].map((f) => {
    const gy = padT + plotH - f * plotH;
    return `<line x1="${padL}" x2="${W}" y1="${gy}" y2="${gy}" stroke="var(--outline-variant)" stroke-width="1"/><text x="${padL - 6}" y="${gy + 4}" text-anchor="end" fill="var(--on-surface-variant)" font-size="10" font-family="var(--font-mono)">${Math.round(f * nice)}</text>`;
  }).join('');
  const bars = rows.map((r, i) => {
    const x = padL + i * step + (step - bw) / 2;
    let base = padT + plotH;
    const total = series.reduce((s, k) => s + (r[k.key] || 0), 0);
    const segs = series.filter((s) => r[s.key]).map((s, j, arr) => {
      const h = Math.max(1, y(r[s.key]) - (j < arr.length - 1 ? 2 : 0)); // 2px surface gap between segments
      base -= y(r[s.key]);
      const top = j === arr.length - 1;
      return top ? `<path d="${roundedTop(x, base, bw, h)}" fill="${s.color}"/>` : `<rect x="${x}" y="${base + (y(r[s.key]) - h)}" width="${bw}" height="${h}" fill="${s.color}"/>`;
    }).join('');
    const tip = `<b>${esc(r.date || r.label)}</b>` + series.map((s) => `<div class="row" style="gap:6px"><span class="dot" style="background:${s.color}"></span><span class="grow">${s.label}</span><b class="num">${r[s.key] || 0}</b></div>`).join('') + `<div class="muted">Total ${total}</div>`;
    const lbl = i % Math.ceil(rows.length / 7) === 0 || i === rows.length - 1 ? `<text x="${x + bw / 2}" y="${H - 4}" text-anchor="middle" fill="var(--on-surface-variant)" font-size="10" font-family="var(--font-body)">${esc(r.label)}</text>` : '';
    return `<g>${segs}<rect x="${padL + i * step}" y="${padT}" width="${step}" height="${plotH}" fill="transparent" data-tip="${esc(tip)}"/>${lbl}</g>`;
  }).join('');
  const legend = `<div class="row gap-md label-md muted">${series.map((s) => `<span class="row gap-xs"><span class="dot" style="background:${s.color}"></span>${s.label}</span>`).join('')}</div>`;
  const table = `<details class="label-md muted"><summary style="cursor:pointer">Table view</summary><table class="table"><thead><tr><th>Day</th>${series.map((s) => `<th>${s.label}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr><td>${esc(r.date || r.label)}</td>${series.map((s) => `<td class="num">${r[s.key] || 0}</td>`).join('')}</tr>`).join('')}</tbody></table></details>`;
  return `<div class="col gap-sm">${legend}<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" preserveAspectRatio="none" role="img" aria-label="${esc(title)}" style="display:block;overflow:visible">${grid}${bars}</svg>${table}</div>`;
}

function roundedTop(x, y, w, h) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}
function niceMax(v) { v = Math.max(4, v); const p = 10 ** Math.floor(Math.log10(v)); const m = Math.ceil(v / p) * p; return m % 2 ? m + p : m; }

/** One floating tooltip per container for every [data-tip] element. */
export function wireTooltips(container) {
  let tip;
  container.addEventListener('mousemove', (e) => {
    const t = e.target.closest?.('[data-tip]');
    if (!t) { tip?.remove(); tip = null; return; }
    if (!tip) { tip = document.createElement('div'); tip.className = 'menu body-sm'; tip.style.pointerEvents = 'none'; tip.style.padding = '8px 10px'; tip.style.minWidth = '150px'; document.body.append(tip); }
    tip.innerHTML = t.dataset.tip;
    const x = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8);
    const y = Math.max(8, e.clientY - tip.offsetHeight - 10);
    tip.style.left = `${x}px`; tip.style.top = `${y}px`;
  });
  container.addEventListener('mouseleave', () => { tip?.remove(); tip = null; });
}

/**
 * One series over x (time or run number): 2px line, recessive grid, optional dashed limit line, a crosshair band
 * per point with a tooltip, and a table view. rows: [{ label, value }]. A single series needs no legend: the
 * title names it. Two measures on different scales are two charts, never a second axis.
 */
export function lineChart(rows, { title, unit = '', height = 140, width = 600, limit, limitLabel = 'Limit', color = 'var(--secondary)', fmt = (v) => `${v}${unit ? ` ${unit}` : ''}` } = {}) {
  if (!rows.length) return `<div class="muted body-sm">No data yet.</div>`;
  const W = Math.max(240, Math.round(width)), H = height, padL = 40, padR = 8, padB = 18, padT = 8;
  const max = niceMax(Math.max(...rows.map((r) => r.value || 0), limit || 0) * 1.1);
  const plotW = W - padL - padR, plotH = H - padB - padT;
  const step = rows.length > 1 ? plotW / (rows.length - 1) : 0;
  const x = (i) => padL + (rows.length > 1 ? i * step : plotW / 2);
  const y = (v) => padT + plotH - (v / max) * plotH;
  const grid = [0, 0.5, 1].map((f) => {
    const gy = padT + plotH - f * plotH;
    return `<line x1="${padL}" x2="${W - padR}" y1="${gy}" y2="${gy}" stroke="var(--outline-variant)" stroke-width="1"/><text x="${padL - 6}" y="${gy + 4}" text-anchor="end" fill="var(--on-surface-variant)" font-size="10" font-family="var(--font-mono)">${shortNum(f * max)}</text>`;
  }).join('');
  const line = rows.map((r, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(r.value || 0).toFixed(1)}`).join(' ');
  const lim = limit > 0 ? `<line x1="${padL}" x2="${W - padR}" y1="${y(limit)}" y2="${y(limit)}" stroke="var(--on-surface-variant)" stroke-width="1" stroke-dasharray="4 4"/><text x="${W - padR}" y="${y(limit) - 4}" text-anchor="end" fill="var(--on-surface-variant)" font-size="10" font-family="var(--font-body)">${esc(limitLabel)} ${esc(fmt(limit))}</text>` : '';
  const band = rows.length > 1 ? step : plotW;
  const hits = rows.map((r, i) => {
    const tip = `<b>${esc(r.label)}</b><div class="row" style="gap:6px"><span class="dot" style="background:${color}"></span><span class="grow">${esc(title)}</span><b class="num">${esc(fmt(r.value))}</b></div>${r.note ? `<div class="muted">${esc(r.note)}</div>` : ''}`;
    return `<g class="hit"><line x1="${x(i)}" x2="${x(i)}" y1="${padT}" y2="${padT + plotH}" stroke="var(--outline)" stroke-width="1" opacity="0"/><circle cx="${x(i)}" cy="${y(r.value || 0)}" r="4" fill="${color}" stroke="var(--surface-container)" stroke-width="2" opacity="${rows.length <= 12 ? 1 : 0}"/><rect x="${Math.max(padL, x(i) - band / 2)}" y="${padT}" width="${Math.min(W - padR, x(i) + band / 2) - Math.max(padL, x(i) - band / 2)}" height="${plotH}" fill="transparent" data-tip="${esc(tip)}"/></g>`;
  }).join('');
  const ticks = rows.map((r, i) => (i % Math.ceil(rows.length / 6) === 0 || i === rows.length - 1 ? `<text x="${x(i)}" y="${H - 4}" text-anchor="${i === 0 && rows.length > 1 ? 'start' : i === rows.length - 1 && rows.length > 1 ? 'end' : 'middle'}" fill="var(--on-surface-variant)" font-size="10" font-family="var(--font-body)">${esc(r.label)}</text>` : '')).join('');
  const table = `<details class="label-md muted"><summary style="cursor:pointer">Table view</summary><table class="table"><thead><tr><th></th><th>${esc(title)}</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${esc(r.label)}</td><td class="num">${esc(fmt(r.value))}</td></tr>`).join('')}</tbody></table></details>`;
  return `<div class="col gap-xs line-chart"><span class="label-md muted">${esc(title)}</span><svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(title)}" style="display:block;overflow:visible;max-width:100%">${grid}${lim}<path d="${line}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>${hits}${ticks}</svg>${table}</div>`;
}
function shortNum(v) { return v >= 10000 ? `${Math.round(v / 1000)}k` : v >= 100 ? String(Math.round(v)) : String(Math.round(v * 10) / 10); }
