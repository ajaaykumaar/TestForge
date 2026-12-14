// Living component sheet: the canonical markup for every component in frontend/css/app.css.
import { html, icon, render, badge, resultBar, toast, modal, drawer } from '../lib.js';

export default async function styleguide(root, ctx) {
  render(root, html`${ctx.head('Design system', 'Canonical components from docs/design.md: copy this markup, do not invent new styles.')}
  <div class="grid g3">
    <section class="card"><div class="card-head"><span class="h-sm">Buttons</span></div><div class="card-body row wrap">
      <button class="btn primary">${icon('play_arrow', 'sm')} Run selected suite</button><button class="btn">Secondary</button>
      <button class="btn secondary">Inspect trace</button><button class="btn ghost">Ghost</button><button class="btn danger">Delete</button>
      <button class="btn icon-only" aria-label="Refresh">${icon('refresh')}</button><button class="btn sm">Small</button><button class="btn" disabled>Disabled</button></div></section>
    <section class="card"><div class="card-head"><span class="h-sm">Badges</span></div><div class="card-body row wrap">
      ${badge('pass')} ${badge('fail')} ${badge('flaky')} ${badge('running')} ${badge('queued', '')} ${badge('critical')}
      <span class="badge numeric fail">3</span><span class="row gap-xs"><span class="dot pass"></span>Healthy</span><span class="row gap-xs"><span class="dot live"></span>Live</span>
      <span class="chip">${icon('label', 'sm')} @smoke <button aria-label="Remove">${icon('close', 'sm')}</button></span></div></section>
    <section class="card"><div class="card-head"><span class="h-sm">Inputs</span></div><div class="card-body col gap-md">
      <div class="field"><label>Target URL</label><input class="input mono" value="https://staging.acme.dev"></div>
      <div class="input-icon">${icon('search', 'sm')}<input class="input" placeholder="Search test cases"></div>
      <div class="row"><select class="select" style="width:auto"><option>chromium</option></select><label class="switch"><input type="checkbox" checked><span></span></label>
      <div class="seg"><button aria-pressed="true">Web</button><button aria-pressed="false">Android</button><button aria-pressed="false">iOS</button></div></div></div></section>
    <section class="card"><div class="card-head"><span class="h-sm">KPI cards</span></div><div class="card-body grid g2">
      <div class="card kpi"><span class="label">${icon('check_circle', 'sm ok')}Pass rate</span><span class="value">96.4%</span><span class="delta">+1.2 vs last 7d</span></div>
      <div class="card kpi"><span class="label">${icon('timer', 'sm')}p95 duration</span><span class="value">4m 12s</span>${resultBar({ passed: 80, failed: 6, flaky: 4 })}</div></div></section>
    <section class="card"><div class="card-head"><span class="h-sm">Table</span></div><div class="card-body flush table-wrap"><table class="table interactive">
      <thead><tr><th>Test</th><th>Status</th><th class="num">Duration</th></tr></thead>
      <tbody><tr><td class="mono-sm">checkout › applies promo</td><td>${badge('pass')}</td><td class="num mono-sm">1.8s</td></tr>
      <tr><td class="mono-sm">cart › removes item</td><td>${badge('fail')}</td><td class="num mono-sm">4.2s</td></tr></tbody></table></div></section>
    <section class="card"><div class="card-head"><span class="h-sm">Feedback</span></div><div class="card-body col gap-md">
      <div class="callout info">${icon('info')}<span>Validator ran 42 checks.</span></div><div class="callout warning">${icon('warning')}<span>2 undefined steps.</span></div>
      <div class="row"><button class="btn sm" data-t>Toast</button><button class="btn sm" data-m>Modal</button><button class="btn sm" data-d>Drawer</button></div></div></section>
  </div>`);
  root.querySelector('[data-t]').onclick = () => toast('Baseline approved', 'success');
  root.querySelector('[data-m]').onclick = () => modal({ title: 'Rotate secret', fields: [{ name: 'k', label: 'Key', required: true }] });
  root.querySelector('[data-d]').onclick = () => drawer({ title: 'Run #128', subtitle: 'chromium · staging', body: html`<pre class="code">await page.getByRole('button', { name: 'Pay now' }).click();</pre>` });
}
