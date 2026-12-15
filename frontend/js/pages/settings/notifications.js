// Notifications: what each user hears about (in the bell and by email), and, for admins, the SMTP server.
import { $, api, html, icon, render, on, busy, formValues, toast, modal, checkResult } from '../../lib.js';
import { can } from '../../state.js';

export default async function notifications(el) {
  const admin = can('admin');
  const load = () => Promise.all([api('/notifications/prefs'), api('/me').catch(() => ({})), admin ? api('/integrations').catch(() => []) : [], admin ? api('/secrets').catch(() => []) : []]);
  let [{ kinds, prefs, email }, me, integrations, secrets] = await load();

  const draw = () => {
    const smtp = integrations.find((i) => i.id === 'email');
    const s = smtp?.settings ?? {};
    const hasPw = secrets.some((x) => x.key === 'SMTP_PASSWORD');
    render(el, html`<div class="grid g2" style="max-width:1180px;align-items:start">
      <section class="card"><div class="card-head">${icon('notifications', 'sm')}<span class="h-sm grow">What I get notified about</span></div>
        <div class="card-body col gap-sm">
          ${!email.configured ? html`<div class="callout info">${icon('info')}<span class="body-sm">Email is not set up${admin ? ': configure SMTP on the right.' : '. Ask an admin to set up SMTP; until then notices only appear in the bell.'}</span></div>`
            : !me.email ? html`<div class="callout warn">${icon('warning')}<span class="body-sm">Your account has no email address. Ask an admin to add one.</span></div>` : ''}
          <table class="table"><thead><tr><th>Event</th><th style="width:90px;text-align:center">In app</th><th style="width:90px;text-align:center">Email</th></tr></thead><tbody>
            ${kinds.filter((k) => admin || !['device', 'system'].includes(k.id)).map((k) => html`<tr><td>${k.label}</td>
              <td style="text-align:center"><label class="switch" title="Show in the bell"><input type="checkbox" data-pref="inApp" data-kind="${k.id}" ${prefs.inApp[k.id] ? 'checked' : ''} aria-label="${k.label} in app"><span></span></label></td>
              <td style="text-align:center"><label class="switch" title="Send an email"><input type="checkbox" data-pref="email" data-kind="${k.id}" ${prefs.email[k.id] ? 'checked' : ''} ${email.configured && me.email ? '' : 'disabled'} aria-label="${k.label} by email"><span></span></label></td></tr>`)}
          </tbody></table>
          <p class="muted body-sm" style="margin:0">You are not notified about your own actions. Notices about a project only reach people who can open it.</p></div></section>
      ${admin ? html`<section class="card"><div class="card-head">${icon('mail', 'sm')}<span class="h-sm grow">Email server (SMTP)</span>${smtp?.enabled ? html`<span class="badge ok">ON</span>` : html`<span class="badge muted">OFF</span>`}</div>
        <form class="card-body col gap-md" data-smtp>
          <label class="row" style="justify-content:space-between"><span class="label-lg">Send email notifications</span><span class="switch"><input type="checkbox" name="enabled" ${smtp?.enabled ? 'checked' : ''}><span></span></span></label>
          <div class="grid g2">
            <div class="field"><label>Host</label><input class="input" name="host" value="${s.host ?? ''}" placeholder="smtp.example.com" autocomplete="off"></div>
            <div class="field"><label>Port</label><input class="input" name="port" type="number" value="${s.port ?? '587'}"></div>
            <div class="field"><label>Security</label><select class="select" name="security">${[['starttls', 'STARTTLS (587)'], ['tls', 'TLS (465)'], ['none', 'None (local relay only)']].map(([v, l]) => html`<option value="${v}" ${(s.security ?? 'starttls') === v ? 'selected' : ''}>${l}</option>`)}</select></div>
            <div class="field"><label>Username</label><input class="input" name="username" value="${s.username ?? ''}" autocomplete="off"></div>
            <div class="field" style="grid-column:1/-1"><label>From</label><input class="input" name="from" value="${s.from ?? ''}" placeholder="TestForge &lt;qa@example.com&gt;"></div>
            <div class="field" style="grid-column:1/-1"><label>Password</label><input class="input" name="password" type="password" autocomplete="new-password" placeholder="${hasPw ? 'Stored (secret SMTP_PASSWORD); type to replace' : 'Stored encrypted as the secret SMTP_PASSWORD'}"></div>
          </div>
          <div class="row gap-sm"><button class="btn primary" type="submit">${icon('save', 'sm')} Save</button><button class="btn" type="button" data-check-mail title="Connects and signs in to the saved server without sending anything">${icon('network_check', 'sm')} Test connection</button><button class="btn" type="button" data-test-mail>${icon('send', 'sm')} Send test email</button><span class="grow"></span>
            ${email.last ? html`<span class="muted body-sm" title="${email.last.error ?? ''}">Last email ${email.last.ok ? 'sent' : html`<b class="err">failed</b>`}</span>` : ''}</div>
          <div data-check-slot></div>
          <p class="muted body-sm" style="margin:0">Links in emails use <code>TF_PUBLIC_URL</code>. Each recipient gets their own message.</p>
        </form></section>` : ''}
    </div>`);
  };
  draw();

  on(el, 'change', '[data-pref]', async (_e, inp) => {
    try { prefs = await api('/notifications/prefs', { method: 'PUT', body: { [inp.dataset.pref]: { [inp.dataset.kind]: inp.checked } } }); }
    catch (err) { inp.checked = !inp.checked; toast(err.message, 'error'); }
  });
  on(el, 'submit', '[data-smtp]', async (e, form) => {
    e.preventDefault();
    const v = formValues(form);
    await busy($('[type=submit]', form), async () => {
      if (v.password) await api('/secrets', { method: 'POST', body: { key: 'SMTP_PASSWORD', value: v.password } });
      await api('/integrations/email', { method: 'PATCH', body: { enabled: !!v.enabled, settings: { host: v.host.trim(), port: String(v.port ?? 587), security: v.security, username: v.username.trim(), from: v.from.trim() } } });
      [{ kinds, prefs, email }, me, integrations, secrets] = await load();
      draw();
    }, 'Email settings saved');
  });
  on(el, 'click', '[data-check-mail]', async (_e, b) => {
    const r = await busy(b, () => api('/selftest/email', { method: 'POST' }));
    if (r) render($('[data-check-slot]', el), checkResult(r));
  });
  on(el, 'click', '[data-test-mail]', async () => {
    await modal({
      title: 'Send a test email', subtitle: 'Uses the saved settings (save first), even while email notifications are off.',
      fields: [{ name: 'to', label: 'To', type: 'email', required: true, value: me.email ?? '' }], submitLabel: 'Send',
      onSubmit: async (v) => { const r = await api('/notifications/email/test', { method: 'POST', body: v }); toast(`Sent to ${r.accepted.join(', ') || v.to}`, 'ok'); return r; },
    });
  });
}
