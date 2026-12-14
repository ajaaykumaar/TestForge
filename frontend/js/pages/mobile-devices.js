// Mobile › Android / iOS › Devices: every device TestForge can drive for this platform (emulators / simulators,
// USB devices, BrowserStack), the app builds to install, and the Appium server that runs the Cucumber scenarios.
import { $, api, html, icon, render, on, busy, empty, fmtAgo, modal, badge, confirmDialog, toast } from '../lib.js';
import { state, can } from '../state.js';
import { PLATFORM_LABEL, wfBase } from '../components/workflow.js';

const KIND = { emulator: ['Emulator', 'smartphone'], simulator: ['Simulator', 'phone_iphone'], device: ['Real device', 'usb'], cloud: ['Cloud', 'cloud'] };
const fmtSize = (n) => (n ? `${(n / 1048576).toFixed(1)} MB` : '');

export default async function mobileDevices(root, ctx) {
  ctx.fill();
  const platform = ctx.params.platform;
  const label = PLATFORM_LABEL[platform];
  const driver = platform === 'android' ? 'uiautomator2' : 'xcuitest';
  let lab = await api('/devices/lab');
  let appium = null;

  render(root, html`<div data-head></div><div data-status style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) auto;gap:12px;margin-bottom:12px"></div>
    <div class="split grow" style="grid-template-columns:minmax(0,1fr) minmax(340px,420px)">
      <section class="card"><div class="card-head">${icon(platform === 'ios' ? 'phone_iphone' : 'smartphone', 'sm')}<span class="h-sm grow">${label} devices</span><span class="muted label-md" data-n></span></div>
        <div class="card-body flush scroll grow" data-devices></div></section>
      <div class="col gap-md" style="min-height:0">
        <section class="card" style="flex:1 1 55%;min-height:0"><div class="card-head">${icon('apps', 'sm')}<span class="h-sm grow">App builds</span>
            ${can('run') ? html`<button class="btn sm" data-register>${icon('link', 'sm')} Installed app</button><label class="btn sm primary" style="cursor:pointer">${icon('upload', 'sm')} Upload<input type="file" hidden data-upload accept="${platform === 'android' ? '.apk,.aab' : '.ipa,.zip'}"></label>` : ''}</div>
          <div class="card-body flush scroll grow" data-builds></div></section>
        <section class="card" style="flex:1 1 45%;min-height:0"><div class="card-head">${icon('dns', 'sm')}<span class="h-sm grow">Appium server</span><span data-appium-badge></span></div>
          <div class="card-body scroll grow" data-appium>${html`<div class="spinner"></div>`}</div></section>
      </div>
    </div>`);

  const drawHead = () => render($('[data-head]', root), ctx.head(`${label} · Devices`, `Emulators, simulators, USB devices and cloud devices available for ${state.project.name}. Appium drives them; Cucumber scenarios run on the ones you pick in Execute.`, html`
    ${can('run') ? html`<button class="btn" data-refresh>${icon('refresh', 'sm')} Rediscover</button>` : ''}<a class="btn primary" href="#${wfBase(platform)}/execute">${icon('play_circle', 'sm')} Execute</a>`));

  const drawStatus = () => {
    const d = lab.discovery ?? {};
    const pill = (ok, title, text, action = '') => html`<div class="card kpi" style="min-width:0"><span class="label">${icon(ok ? 'check_circle' : 'error', `sm ${ok ? 'ok' : 'warn'}`)}${title}${action ? html`<span class="grow"></span>${action}` : ''}</span><span class="body-sm ${ok ? '' : 'muted'}" style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden" title="${text}">${text}</span></div>`;
    const local = (lab.targets ?? []).filter((t) => t.platform === platform && t.kind !== 'cloud').length;
    const cloud = (lab.targets ?? []).filter((t) => t.platform === platform && t.kind === 'cloud').length;
    render($('[data-status]', root), html`
      ${pill(local > 0, platform === 'android' ? 'Android SDK & emulators' : 'Xcode & simulators', local ? `${local} local target(s) found` : d[platform] || 'No local targets found')}
      ${pill(cloud > 0, 'BrowserStack', cloud ? `${cloud} cloud device(s)` : d.browserstack || 'Not linked', cloud ? '' : html`<a class="label-md" href="#/settings/integrations">Link BrowserStack</a>`)}
      ${pill(!d.appium, 'Appium', d.appium || `Reachable at ${lab.settings?.appiumUrl}`)}
      <div class="card kpi" style="min-width:160px"><span class="label">${icon('schedule', 'sm')}Discovered</span><span class="body-sm">${lab.discoveredAt ? fmtAgo(lab.discoveredAt) : 'never'}</span></div>`);
  };

  const drawDevices = () => {
    const ts = (lab.targets ?? []).filter((t) => t.platform === platform);
    $('[data-n]', root).textContent = String(ts.length);
    render($('[data-devices]', root), ts.length ? html`<table class="table"><thead><tr><th>Device</th><th>Type</th><th>OS</th><th>Provider</th><th>State</th><th></th></tr></thead><tbody>
      ${ts.map((t) => html`<tr><td><div class="row gap-sm">${icon(KIND[t.kind]?.[1] ?? 'devices', 'sm muted')}<div class="col" style="gap:0"><span class="label-lg">${t.name}</span><span class="mono-sm muted">${t.id}</span></div></div></td>
        <td>${KIND[t.kind]?.[0] ?? t.kind}</td><td>${t.osVersion ?? '–'}</td><td>${t.provider}</td><td>${t.state ? badge(t.state, ['running', 'booted', 'online', 'device', 'available'].includes(t.state) ? 'pass' : '') : '–'}</td>
        <td class="num"><a class="btn sm ghost" href="#${wfBase(platform)}/execute?target=${encodeURIComponent(t.id)}">${icon('play_arrow', 'sm')} Run here</a></td></tr>`)}</tbody></table>`
      : empty(platform === 'ios' ? 'phone_iphone' : 'smartphone', `No ${label} devices yet`, platform === 'android'
        ? 'Start an Android emulator (AVD) or plug in a device with USB debugging, set the SDK path in Device Lab, then Rediscover. Or link BrowserStack for cloud devices.'
        : 'iOS simulators need macOS with Xcode. From Windows or Linux, link BrowserStack to run on real iPhones and iPads.',
        html`<a class="btn" href="#/device-lab">Device Lab settings</a>`));
  };

  const drawBuilds = () => {
    const bs = (lab.builds ?? []).filter((b) => b.platform === platform);
    render($('[data-builds]', root), bs.length ? html`<div class="list">${bs.map((b) => html`<div class="list-item" style="cursor:default">${icon(b.kind === 'binary' ? 'inventory_2' : 'install_mobile', 'sm muted')}
      <div class="col grow" style="gap:0;min-width:0"><span class="label-lg truncate">${b.name}</span><span class="muted body-sm truncate">${b.kind === 'binary' ? `${fmtSize(b.size)} · uploaded ${fmtAgo(b.uploadedAt)} by ${b.uploadedBy}` : b.appPackage || b.bundleId}${b.browserstackUrl ? ' · on BrowserStack' : ''}</span></div>
      ${can('run') ? html`<button class="btn ghost icon-only sm" data-del-build="${b.id}" aria-label="Remove ${b.name}">${icon('delete', 'sm')}</button>` : ''}</div>`)}</div>`
      : empty('apps', 'No builds', platform === 'android' ? 'Upload an .apk or .aab, or register an app that is already installed (package + activity).' : 'Upload an .ipa (devices / BrowserStack) or a zipped .app (simulators), or register an installed bundle id.'));
  };

  const drawAppium = async () => {
    appium = await api('/appium').catch(() => null);
    const box = $('[data-appium]', root);
    if (!appium) { render(box, html`<div class="muted body-sm">Appium status unavailable.</div>`); return; }
    const drv = appium.drivers?.[driver];
    render($('[data-appium-badge]', root), appium.running ? badge('running', 'pass') : badge('stopped'));
    const admin = can('admin');
    render(box, html`<div class="col gap-sm">
      <div class="row gap-sm"><span class="label-md muted" style="width:90px">Server</span><span class="body-sm grow">${appium.installed ? `Appium ${appium.version}` : 'Not installed in the framework workspace'} · ${appium.url}</span></div>
      <div class="row gap-sm"><span class="label-md muted" style="width:90px">Driver</span><span class="body-sm grow">${driver} ${drv?.installed ? html`<span class="ok">${drv.version}</span>` : html`<span class="warn">not installed</span>`}</span>
        ${admin && appium.installed && !drv?.installed ? html`<button class="btn sm" data-driver="${driver}" ${appium.installing ? 'disabled' : ''}>${icon('download', 'sm')} Install</button>` : ''}</div>
      ${admin && appium.installed ? html`<div class="row gap-sm">${appium.running ? html`<button class="btn sm" data-appium-stop>${icon('stop', 'sm')} Stop</button>` : html`<button class="btn sm primary" data-appium-start>${icon('play_arrow', 'sm')} Start on 127.0.0.1:4723</button>`}</div>` : ''}
      ${!admin ? html`<span class="muted body-sm">An admin starts Appium and installs drivers.</span>` : ''}
      ${appium.log?.length ? html`<pre class="term" style="margin:0;max-height:140px">${appium.log.slice(-25).join('\n')}</pre>` : ''}
    </div>`);
  };

  drawHead(); drawStatus(); drawDevices(); drawBuilds(); drawAppium();
  const reload = async () => { lab = await api('/devices/lab'); drawStatus(); drawDevices(); drawBuilds(); };

  on(root, 'click', '[data-refresh]', (_e, b) => busy(b, async () => { await api('/devices/lab/refresh', { method: 'POST' }); await reload(); }, 'Discovery finished'));
  on(root, 'change', '[data-upload]', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    toast(`Uploading ${file.name}…`);
    try { await api(`/apps/upload?name=${encodeURIComponent(file.name)}`, { method: 'POST', form: file }); toast('Build uploaded', 'success'); await reload(); }
    catch (err) { toast(err.message, 'error'); }
    e.target.value = '';
  });
  on(root, 'click', '[data-register]', async () => {
    const r = await modal({
      title: `Register an installed ${label} app`, subtitle: 'For apps already on the device: TestForge launches them instead of installing a build.',
      fields: platform === 'android'
        ? [{ name: 'name', label: 'Name', required: true, placeholder: 'Shop app (debug)' }, { name: 'appPackage', label: 'Package', required: true, placeholder: 'com.example.shop', mono: true }, { name: 'appActivity', label: 'Launch activity', placeholder: '.MainActivity', mono: true }]
        : [{ name: 'name', label: 'Name', required: true, placeholder: 'Shop app' }, { name: 'bundleId', label: 'Bundle id', required: true, placeholder: 'com.example.shop', mono: true }],
      submitLabel: 'Register', onSubmit: (v) => api('/apps', { method: 'POST', body: { ...v, platform } }),
    });
    if (r) { toast('App registered', 'success'); reload(); }
  });
  on(root, 'click', '[data-del-build]', async (_e, b) => {
    if (!(await confirmDialog('Remove this build?', 'The file is deleted from TestForge. Runs that used it keep their results.', { confirmLabel: 'Remove' }))) return;
    await busy(b, () => api(`/apps/${b.dataset.delBuild}`, { method: 'DELETE' }));
    reload();
  });
  on(root, 'click', '[data-driver]', (_e, b) => busy(b, async () => { await api(`/appium/drivers/${b.dataset.driver}`, { method: 'POST' }); await drawAppium(); }, 'Driver installed'));
  on(root, 'click', '[data-appium-start]', (_e, b) => busy(b, async () => { await api('/appium/start', { method: 'POST', body: {} }); await drawAppium(); await reload(); }, 'Appium is running'));
  on(root, 'click', '[data-appium-stop]', (_e, b) => busy(b, async () => { await api('/appium/stop', { method: 'POST' }); await drawAppium(); }, 'Appium stopped'));
}
