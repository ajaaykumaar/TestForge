// Own account: profile + personal API tokens (for the MCP server, CI and scripts).
import { $, api, html, icon, render, on, modal, busy, copy, fmtAgo, confirmDialog, empty } from '../../lib.js';

export default async function account(el) {
  const draw = async () => {
    const me = await api('/me');
    if (me.service) { render(el, html`<div class="callout info">${icon('info')}<span>You are signed in with a service token (<b>${me.name}</b>, ${me.role}). Personal settings need a user account.</span></div>`); return; }
    render(el, html`<div class="grid g2" style="max-width:1080px">
      <section class="card"><div class="card-head">${icon('person', 'sm')}<span class="h-sm">Profile</span></div><div class="card-body"><dl class="kv">
        <dt>Name</dt><dd>${me.name}</dd><dt>Username</dt><dd class="mono-sm">${me.username}</dd><dt>Email</dt><dd>${me.email || '—'}</dd>
        <dt>Role</dt><dd>${{ admin: 'Admin', runner: 'QA engineer', viewer: 'Viewer' }[me.role]}</dd><dt>Jira account</dt><dd class="mono-sm">${me.tracker?.jira || '—'}</dd><dt>GitHub login</dt><dd class="mono-sm">${me.tracker?.github || '—'}</dd>
        <dt>Last sign-in</dt><dd>${fmtAgo(me.lastLoginAt)}</dd>
        <dt>Single sign-on</dt><dd>${me.sso?.length ? me.sso.map((l) => `${l.provider} (last ${fmtAgo(l.lastLoginAt)})`).join(', ') : '—'}${me.passwordless ? html`<div class="muted label-sm">Signs in with single sign-on only</div>` : ''}</dd></dl><p class="muted body-sm">Your admin manages your role, projects and board identities.</p></div></section>
      <section class="card"><div class="card-head">${icon('key', 'sm')}<span class="h-sm grow">Personal API tokens</span><button class="btn sm" data-new>${icon('add', 'sm')} New token</button></div>
        ${me.apiTokensPaused ? html`<div class="callout warning" style="margin:12px 16px 0">${icon('pause_circle')}<span>${me.apiTokensPaused}</span></div>` : ''}
        <div class="card-body flush">${me.apiTokens.length ? html`<table class="table"><thead><tr><th>Name</th><th>Prefix</th><th>Created</th><th>Last used</th><th></th></tr></thead><tbody>
          ${me.apiTokens.map((t) => html`<tr><td>${t.name}</td><td class="mono-sm">${t.prefix}…</td><td class="muted">${fmtAgo(t.createdAt)}</td><td class="muted">${t.lastUsedAt ? fmtAgo(t.lastUsedAt) : 'never'}</td><td class="actions"><button class="btn ghost sm" data-revoke="${t.id}">Revoke</button></td></tr>`)}</tbody></table>`
        : empty('key_off', 'No tokens', 'Create one for the TestForge MCP server (TESTFORGE_TOKEN), CI triggers or scripts. It acts with your role.')}</div></section></div>`);
  };
  on(el, 'click', '[data-new]', async () => {
    const r = await modal({ title: 'New API token', fields: [{ name: 'name', label: 'What is it for?', placeholder: 'VS Code MCP', required: true }], submitLabel: 'Create token',
      onSubmit: (v) => api('/me/tokens', { method: 'POST', body: v }) });
    if (!r) return;
    await modal({ title: 'Copy your token now', body: html`<p class="body-sm" style="margin:0">It is shown once. Store it in your MCP or CI secret settings.</p><pre class="code" style="white-space:pre-wrap;word-break:break-all">${r.token}</pre>`, submitLabel: 'Copy and close', onSubmit: () => copy(r.token) });
    draw();
  });
  on(el, 'click', '[data-revoke]', async (_e, b) => {
    if (await confirmDialog('Revoke token?', 'Anything using it stops working immediately.', { confirmLabel: 'Revoke' })) await busy(b, () => api(`/me/tokens/${b.dataset.revoke}`, { method: 'DELETE' }), 'Token revoked');
    draw();
  });
  await draw();
}
