// Device Lab: native-app targets across platforms, emulated browser devices for responsive web runs, and lab settings
// (Appium URL, Android SDK path, BrowserStack). Admins change settings; QA engineers add custom browser devices.
import { $, $$, api, html, icon, render, on, busy, empty, fmtAgo, modal, badge, toast, formValues, confirmDialog } from '../lib.js';
import { can } from '../state.js';

const TABS = [['targets', 'Native app targets', 'devices'], ['browser', 'Browser devices', 'devices_other'], ['settings', 'Lab settings', 'settings']];

export default async function deviceLab(root, ctx) {
  ctx.fill();
  let tab = ctx.query.tab || 'targets';
  let lab = await api('/devices/lab');
  let catalogue = null;
  let q = '';

  render(root, html`${ctx.head('Device Lab', 'Everything TestForge can run on: emulators, simulators, USB and cloud devices for apps; emulated phones and tablets for responsive web.',
      can('run') ? html`<button class="btn" data-refresh>${icon('refresh', 'sm')} Rediscover</button>` : '')}
    <section class="card grow"><div class="tabs" role="tablist" style="padding:0 8px">${TABS.map(([id, l, ic]) => html`<button role="tab" data-tab="${id}" aria-selected="${id === tab}">${icon(ic, 'sm')}${l}</button>`)}</div>
      <div class="card-body flush scroll grow" data-body></div></section>`);

  const drawTargets = () => {
    const ts = lab.targets ?? [];
    const d = lab.discovery ?? {};
    return html`${Object.entries(d).filter(([, v]) => v).length ? html`<div class="col gap-xs" style="padding:12px 16px;border-bottom:1px solid var(--outline-variant)">${Object.entries(d).filter(([, v]) => v).map(([k, v]) => html`<div class="body-sm muted">${icon('info', 'sm')} <b>${k}</b>: ${v}</div>`)}</div>` : ''}
      ${ts.length ? html`<table class="table"><thead><tr><th>Device</th><th>Platform</th><th>Type</th><th>OS</th><th>Provider</th><th>State</th></tr></thead><tbody>
        ${ts.map((t) => html`<tr><td><div class="col" style="gap:0"><span class="label-lg">${t.name}</span><span class="mono-sm muted">${t.id}</span></div></td><td>${t.platform === 'ios' ? 'iOS' : 'Android'}</td><td>${t.kind}</td><td>${t.osVersion ?? '–'}</td><td>${t.provider}</td><td>${t.state ? badge(t.state) : '–'}</td></tr>`)}</tbody></table>`
      : empty('devices', 'No app targets found', `Last discovery ${lab.discoveredAt ? fmtAgo(lab.discoveredAt) : 'never'}. Start an emulator or simulator, connect a device, or link BrowserStack, then Rediscover.`)}`;
  };

  const drawBrowser = () => {
    const rows = (catalogue ?? []).filter((d) => !q || `${d.name} ${d.platform} ${d.formFactor}`.toLowerCase().includes(q));
    return html`<div class="row gap-md" style="padding:10px 16px;border-bottom:1px solid var(--outline-variant)"><div class="input-icon grow" style="max-width:340px">${icon('search', 'sm')}<input class="input" placeholder="Filter ${catalogue?.length ?? ''} devices" data-q value="${q}"></div><span class="grow"></span>
        ${can('run') ? html`<button class="btn sm primary" data-add>${icon('add', 'sm')} Custom device</button>` : ''}</div>
      <table class="table"><thead><tr><th>Device</th><th>Platform</th><th>Form</th><th>Viewport</th><th>Engine</th><th>Source</th><th></th></tr></thead><tbody>
      ${rows.map((d) => html`<tr><td class="label-lg">${d.name}</td><td>${d.platform}</td><td>${d.formFactor} · ${d.orientation}</td><td class="mono-sm">${d.descriptor.viewport.width}×${d.descriptor.viewport.height} @${d.descriptor.deviceScaleFactor}x</td><td>${d.engine}</td><td>${d.source === 'custom' ? badge('custom', 'info') : 'Playwright'}</td>
        <td class="num">${d.source === 'custom' && can('admin') ? html`<button class="btn ghost icon-only sm" data-del="${d.id}" aria-label="Remove ${d.name}">${icon('delete', 'sm')}</button>` : ''}</td></tr>`)}</tbody></table>`;
  };

  const drawSettings = () => {
    const s = lab.settings ?? {};
    const admin = can('admin');
    return html`<form class="col gap-md" style="padding:16px;max-width:640px" data-settings novalidate>
      <div class="field"><label>Appium server URL</label><input class="input mono" name="appiumUrl" value="${s.appiumUrl ?? ''}" ${admin ? '' : 'disabled'}><span class="hint">The managed server listens on http://127.0.0.1:4723. Point this at your own Appium or a grid if you prefer.</span></div>
      <div class="field"><label>Android SDK path</label><input class="input mono" name="androidSdk" value="${s.androidSdk ?? ''}" placeholder="C:\\Users\\you\\AppData\\Local\\Android\\Sdk" ${admin ? '' : 'disabled'}><span class="hint">Folder that contains platform-tools and emulator. Leave empty to use ANDROID_HOME.</span></div>
      <label class="row" style="justify-content:space-between"><span class="col gap-xs"><span class="label-lg">BrowserStack App Automate</span><span class="muted body-sm">Lists cloud Android and iOS devices. Needs secrets BROWSERSTACK_USERNAME and BROWSERSTACK_ACCESS_KEY.</span></span><span class="switch"><input type="checkbox" name="browserstack" ${s.browserstack ? 'checked' : ''} ${admin ? '' : 'disabled'}><span></span></span></label>
      ${admin ? html`<div><button class="btn primary" type="submit">${icon('save', 'sm')} Save settings</button></div>` : html`<span class="muted body-sm">Only admins change lab settings.</span>`}</form>`;
  };

  const draw = async () => {
    $$('[data-tab]', root).forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
    if (tab === 'browser' && !catalogue) catalogue = await api('/devices');
    render($('[data-body]', root), tab === 'targets' ? drawTargets() : tab === 'browser' ? drawBrowser() : drawSettings());
  };
  await draw();

  on(root, 'click', '[data-tab]', (_e, b) => { tab = b.dataset.tab; draw(); });
  on(root, 'input', '[data-q]', (e) => { q = e.target.value.toLowerCase(); const pos = e.target.selectionStart; draw().then(() => { const i = $('[data-q]', root); i.focus(); i.setSelectionRange(pos, pos); }); });
  on(root, 'click', '[data-refresh]', (_e, b) => busy(b, async () => { await api('/devices/lab/refresh', { method: 'POST' }); lab = await api('/devices/lab'); draw(); }, 'Discovery finished'));
  on(root, 'submit', '[data-settings]', async (e) => {
    e.preventDefault();
    const v = formValues(e.target);
    await busy($('button[type=submit]', e.target), async () => { await api('/devices/lab/settings', { method: 'PATCH', body: { appiumUrl: v.appiumUrl, androidSdk: v.androidSdk, browserstack: !!v.browserstack } }); lab = await api('/devices/lab'); }, 'Lab settings saved');
  });
  on(root, 'click', '[data-add]', async () => {
    const r = await modal({
      title: 'Custom browser device', subtitle: 'An emulated device profile for responsive web runs (viewport, pixel ratio, user agent, touch).', wide: true,
      fields: [
        { name: 'name', label: 'Name', required: true, placeholder: 'Galaxy Tab S9' },
        { name: 'platform', label: 'Platform', type: 'select', options: ['android', 'ios', 'windows', 'macos', 'other'] },
        { name: 'formFactor', label: 'Form factor', type: 'select', options: ['phone', 'tablet', 'foldable', 'desktop'] },
        { name: 'engine', label: 'Engine', type: 'select', options: ['chromium', 'webkit', 'firefox'] },
        { name: 'width', label: 'Viewport width', type: 'number', value: 412, required: true },
        { name: 'height', label: 'Viewport height', type: 'number', value: 915, required: true },
        { name: 'deviceScaleFactor', label: 'Pixel ratio', type: 'number', value: 2.625 },
        { name: 'userAgent', label: 'User agent', required: true, full: true, mono: true },
      ],
      submitLabel: 'Add device', onSubmit: (v) => api('/devices', { method: 'POST', body: { ...v, width: Number(v.width), height: Number(v.height), deviceScaleFactor: Number(v.deviceScaleFactor) } }),
    });
    if (r) { toast('Device added', 'success'); catalogue = null; draw(); }
  });
  on(root, 'click', '[data-del]', async (_e, b) => {
    if (!(await confirmDialog('Remove this device?', 'Runs that used it keep their results.', { confirmLabel: 'Remove' }))) return;
    await api(`/devices/${b.dataset.del}`, { method: 'DELETE' });
    catalogue = null; draw();
  });
}
