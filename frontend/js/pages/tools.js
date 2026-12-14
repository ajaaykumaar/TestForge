// Test tools: the external programs TestForge drives on the server (k6, Java, JMeter, ZAP), whether each was found,
// its version, and how to install or point TestForge at it. The Docker image ships all of them.
import { $, api, html, icon, render, busy, badge } from '../lib.js';

const USES = { k6: 'Performance tests written for k6', java: 'Runs Apache JMeter and OWASP ZAP', jmeter: 'Performance tests written as JMeter plans (.jmx)', zap: 'Security scans (baseline: crawl + passive rules)' };
const ENV = { k6: 'TF_K6_PATH', java: 'TF_JAVA_PATH or JAVA_HOME', jmeter: 'TF_JMETER_HOME', zap: 'TF_ZAP_HOME' };

export default async function toolsPage(root, ctx) {
  ctx.fill();
  render(root, html`${ctx.head('Test tools', 'External tools TestForge runs on its server. Install them there (the Docker image already has them) or point TestForge at them with the variables below.',
    html`<button class="btn" data-refresh>${icon('refresh', 'sm')} Check again</button>`)}
    <section class="card"><div class="card-body flush" data-list></div></section>`);
  const draw = (list) => render($('[data-list]', root), html`<table class="table"><thead><tr><th>Tool</th><th>Status</th><th>Used for</th><th>Location</th><th>Setting</th></tr></thead><tbody>
    ${list.map((t) => html`<tr><td><span class="label-lg">${t.name}</span></td>
      <td>${t.found ? html`${badge('ready', 'pass')} <span class="mono-sm">${t.version ?? ''}</span>` : html`${badge('missing', 'fail')}<div class="muted label-sm">${t.error ?? ''}</div>`}</td>
      <td class="body-sm">${USES[t.id] ?? ''}</td>
      <td class="mono-sm truncate" style="max-width:340px" title="${t.path ?? ''}">${t.path ?? html`<span class="muted body-sm">${t.hint}</span>`}</td>
      <td class="mono-sm">${ENV[t.id] ?? ''}</td></tr>`)}</tbody></table>`);
  draw(await api('/tools'));
  $('[data-refresh]', root).addEventListener('click', async (e) => { const l = await busy(e.currentTarget, () => api('/tools?refresh=1')); if (l) draw(l); });
}
