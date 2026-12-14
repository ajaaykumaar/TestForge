// Environments & secrets: the URLs tests can target (dev, staging, prod read-only) with per-role sign-in
// credentials, and the encrypted secrets handed to test processes. Changing them needs an admin.
import { $, api, html, icon, render, busy, empty, badge, fmtAgo, modal, toast, confirmDialog } from '../lib.js';
import { can } from '../state.js';

export default async function environmentsPage(root, ctx) {
  ctx.fill();
  const admin = can('admin');
  let [envs, secrets] = await Promise.all([api('/environments'), admin ? api('/secrets').catch(() => []) : []]);
  const probes = new Map();

  render(root, html`${ctx.head('Environments & secrets', 'Where tests run, how they sign in, and the encrypted values they can read. Projects use their own base URL unless a run picks an environment.', admin ? html`<button class="btn primary" data-new>${icon('add', 'sm')} New environment</button>` : '')}
    <div class="grid grow" style="grid-template-columns:${admin ? '1.5fr 1fr' : '1fr'};gap:12px;min-height:0">
      <section class="card" style="min-height:0;display:flex;flex-direction:column"><div class="card-head">${icon('dns', 'sm')}<span class="h-sm grow">Environments</span></div><div class="card-body flush scroll grow" data-envs></div></section>
      ${admin ? html`<section class="card" style="min-height:0;display:flex;flex-direction:column"><div class="card-head">${icon('key', 'sm')}<span class="h-sm grow">Secrets</span><button class="btn sm" data-secret-new>${icon('add', 'sm')} Add</button></div>
        <div class="card-body flush scroll grow" data-secrets></div><div class="card-body muted body-sm" style="border-top:1px solid var(--outline-variant)">Encrypted at rest and passed to test processes as environment variables. Values are never shown again after saving.</div></section>` : ''}
    </div>`);

  const drawEnvs = () => render($('[data-envs]', root), envs.length ? html`<table class="table"><thead><tr><th>Name</th><th>Base URL</th><th>Sign-in</th><th>Health</th><th></th></tr></thead><tbody>
    ${envs.map((e) => { const pr = probes.get(e.id); return html`<tr data-env="${e.id}"><td><span class="label-lg">${e.name}</span>${e.readOnly ? html` ${badge('read-only', 'info')}` : ''}<div class="muted mono-sm">${e.id}</div></td>
      <td class="mono-sm"><a href="${e.baseURL}" target="_blank" rel="noopener">${e.baseURL}</a></td>
      <td class="body-sm">${['customer', 'admin'].map((r) => e.credentials[r] ? html`<div>${r}: <span class="mono-sm">${e.credentials[r].username}</span>${e.credentials[r].hasPassword ? '' : html` <span class="warn label-sm">no password</span>`}</div>` : '')}${!e.credentials.customer && !e.credentials.admin ? html`<span class="muted">none</span>` : ''}</td>
      <td>${pr ? (pr.ok ? html`${badge(String(pr.status), 'pass')} <span class="muted label-sm">${pr.ms} ms</span>` : html`${badge(pr.status ? String(pr.status) : 'down', 'fail')}<div class="muted label-sm truncate" style="max-width:180px">${pr.error ?? ''}</div>`) : html`<button class="btn sm ghost" data-probe>${icon('network_check', 'sm')} Check</button>`}</td>
      <td class="row gap-xs" style="justify-content:flex-end">${admin ? html`<button class="btn sm ghost" data-edit>${icon('edit', 'sm')}</button><button class="btn sm ghost" data-del aria-label="Delete">${icon('delete', 'sm')}</button>` : ''}</td></tr>`; })}</tbody></table>`
    : empty('dns', 'No environments', 'Runs use each project\'s base URL. Add environments to run the same cases against dev, staging or production.'));

  const drawSecrets = () => admin && render($('[data-secrets]', root), secrets.length ? html`<div class="list">${secrets.map((s) => html`<div class="list-item" data-key="${s.key}"><span class="grow col" style="gap:0"><span class="mono-sm">${s.key}</span><span class="muted label-sm">${s.masked} · updated ${fmtAgo(s.updatedAt)}</span></span>
      <button class="btn sm ghost" data-rotate>${icon('autorenew', 'sm')} Replace</button><button class="btn sm ghost icon-only" data-sdel aria-label="Delete ${s.key}">${icon('delete', 'sm')}</button></div>`)}</div>`
    : empty('key', 'No secrets', 'Tokens for Jira, GitHub, AI providers and cloud devices are added from Settings; anything else your tests need goes here.'));
  drawEnvs(); drawSecrets();

  const envForm = (e) => modal({
    title: e ? `Edit ${e.name}` : 'New environment', wide: true, submitLabel: e ? 'Save' : 'Create',
    fields: [
      { name: 'name', label: 'Name', value: e?.name, required: true, placeholder: 'Staging' },
      { name: 'baseURL', label: 'Base URL', value: e?.baseURL, required: true, mono: true, placeholder: 'https://staging.shop.example.com' },
      { name: 'cu', label: 'Customer user', value: e?.credentials.customer?.username, placeholder: 'qa.customer@example.com' },
      { name: 'cp', label: 'Customer password', type: 'password', placeholder: e?.credentials.customer?.hasPassword ? 'Saved; leave empty to keep' : '' },
      { name: 'au', label: 'Admin user', value: e?.credentials.admin?.username },
      { name: 'ap', label: 'Admin password', type: 'password', placeholder: e?.credentials.admin?.hasPassword ? 'Saved; leave empty to keep' : '' },
      { name: 'readOnly', label: 'Read-only (production): never run destructive actions', type: 'switch', value: e?.readOnly, full: true },
    ],
    onSubmit: (v) => {
      const body = { name: v.name, baseURL: v.baseURL.trim(), readOnly: !!v.readOnly, credentials: { customer: { username: v.cu, password: v.cp || undefined }, admin: { username: v.au, password: v.ap || undefined } } };
      return e ? api(`/environments/${e.id}`, { method: 'PUT', body }) : api('/environments', { method: 'POST', body });
    },
  });
  const reload = async () => { [envs, secrets] = await Promise.all([api('/environments'), admin ? api('/secrets').catch(() => []) : []]); drawEnvs(); drawSecrets(); };
  const secretForm = (key) => modal({
    title: key ? `Replace ${key}` : 'Add secret', submitLabel: 'Save',
    fields: [...(key ? [] : [{ name: 'key', label: 'Name', required: true, mono: true, placeholder: 'PAYMENT_SANDBOX_KEY', hint: 'Upper case letters, digits and underscores.' }]), { name: 'value', label: 'Value', type: 'password', required: true }],
    onSubmit: (v) => api('/secrets', { method: 'POST', body: { key: key ?? v.key.trim(), value: v.value } }),
  });

  root.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    if ('new' in b.dataset) { if (await envForm()) { toast('Environment created', 'success'); reload(); } return; }
    if ('secretNew' in b.dataset) { if (await secretForm()) { toast('Secret saved', 'success'); reload(); } return; }
    const key = b.closest('[data-key]')?.dataset.key;
    if (key && 'rotate' in b.dataset) { if (await secretForm(key)) { toast(`${key} replaced`, 'success'); reload(); } return; }
    if (key && 'sdel' in b.dataset) { if (await confirmDialog(`Delete ${key}?`, 'Tests and integrations that read it stop working.', { confirmLabel: 'Delete' })) { await api(`/secrets/${encodeURIComponent(key)}`, { method: 'DELETE' }); reload(); } return; }
    const e = envs.find((x) => x.id === b.closest('[data-env]')?.dataset.env);
    if (!e) return;
    if ('probe' in b.dataset) { const r = await busy(b, () => api(`/environments/${e.id}/probe`, { method: 'POST' })); if (r) { probes.set(e.id, r); drawEnvs(); } return; }
    if ('edit' in b.dataset) { if (await envForm(e)) { toast('Saved', 'success'); reload(); } return; }
    if ('del' in b.dataset && await confirmDialog(`Delete ${e.name}?`, 'Agents and runs that target it must pick another environment.', { confirmLabel: 'Delete' })) { await api(`/environments/${e.id}`, { method: 'DELETE' }); reload(); }
  });
}
