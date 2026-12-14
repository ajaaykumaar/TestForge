// Settings shell: one route per tab, each tab is its own module under ./settings/.
import { html, icon, render } from '../lib.js';
import { can } from '../state.js';

const TABS = [
  ['integrations', 'Jira & GitHub', 'hub'],
  ['ai', 'AI accounts', 'psychology'],
  ['exports', 'Exports & API collection', 'download'],
  ['ci', 'CI / CD', 'integration_instructions'],
  ['notifications', 'Notifications', 'notifications'],
  ['project', 'Project settings', 'tune', 'admin'],
  ['account', 'My account & API tokens', 'person'],
];

export default async function settings(root, ctx) {
  const tab = TABS.find((t) => t[0] === ctx.params.tab) ?? TABS[0];
  ctx.fill();
  render(root, html`${ctx.head('Settings', 'Integrations, AI providers, exports, notifications and project configuration')}
    <div class="tabs" role="tablist">${TABS.filter((t) => !t[3] || can(t[3])).map(([id, label, ic]) => html`<a class="btn ghost" style="border-radius:0;border-bottom:2px solid ${id === tab[0] ? 'var(--primary)' : 'transparent'};${id === tab[0] ? 'color:var(--on-surface)' : ''}" href="#/settings/${id}" role="tab" aria-selected="${id === tab[0]}">${icon(ic, 'sm')}${label}</a>`)}</div>
    <div class="grow scroll" data-tab style="padding-top:16px"></div>`);
  const mod = await import(`./settings/${tab[0]}.js`);
  return mod.default(root.querySelector('[data-tab]'), ctx);
}
