/**
 * Device Lab (Runner screen).
 *  - Mobile web: pick any of ~200 emulated phones / tablets / foldables (plus admin-added devices); they join the main Run.
 *  - Native app: pick an app build and Android / iOS targets (emulators, simulators, USB devices, BrowserStack) → Run app tests (Appium).
 *  - Admin: add a newly launched device, manage the Appium server and drivers.
 */
import { $, $$, api, BADGE, can, esc, modal, onMessage, requires, toast } from './core.js';

const INPUT = 'rounded bg-surface-container-low border border-outline-variant px-gutter-md py-gutter-sm font-mono text-mono-sm text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none';
const BTN = 'inline-flex items-center gap-gutter-xs px-gutter-md py-1 rounded bg-surface-container-high border border-outline-variant text-on-surface font-label text-label-md hover:bg-surface-container-highest';
const PRIMARY = 'inline-flex items-center gap-gutter-xs px-gutter-md py-1 rounded bg-primary text-on-primary font-label text-label-md hover:opacity-90';
const CB = 'rounded border-outline bg-surface-container text-primary focus:ring-primary';
const icon = (n) => `<span class="material-symbols-outlined text-[16px]" aria-hidden="true">${n}</span>`;
const QUICK = ['iphone-17-pro', 'iphone-16', 'iphone-se-3rd-gen', 'pixel-10', 'galaxy-s24', 'galaxy-z-fold-7', 'ipad-pro-11', 'galaxy-tab-s9'];
const STORE = 'tf.runner.devices';
const FF_ICON = { phone: 'smartphone', tablet: 'tablet', foldable: 'devices_fold', desktop: 'desktop_windows' };

export async function mountDeviceLab({ anchor, onChange, currentEnv }) {
  const host = document.createElement('section');
  host.id = 'device-lab';
  host.setAttribute('aria-label', 'Device Lab');
  host.className = 'bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-md';
  anchor.after(host);

  let devices = [];
  let lab = { targets: [], builds: [], discovery: {}, counts: {} };
  const selected = new Set(JSON.parse(localStorage.getItem(STORE) ?? '[]'));
  const filters = { q: '', platform: '', form: '', landscape: false };

  async function load() {
    [devices, lab] = await Promise.all([api('/devices'), api('/devices/lab')]);
    for (const id of [...selected]) if (!devices.some((d) => d.id === id)) selected.delete(id);
    render();
  }

  function persist() { localStorage.setItem(STORE, JSON.stringify([...selected])); onChange?.(); }

  function deviceRows() {
    const q = filters.q.toLowerCase();
    return devices.filter((d) => (filters.landscape || d.orientation === 'portrait')
      && (!filters.platform || d.platform === filters.platform)
      && (!filters.form || d.formFactor === filters.form)
      && (!q || d.name.toLowerCase().includes(q)));
  }

  function render() {
    const list = deviceRows();
    const custom = devices.filter((d) => d.source === 'custom').length;
    host.innerHTML = `
      <header class="flex flex-wrap items-center justify-between gap-gutter-md border-b border-outline-variant pb-gutter-sm">
        <div>
          <h2 class="font-headline text-headline-sm text-on-surface" data-design-text-token="headline-sm">Device Lab</h2>
          <p class="font-body text-body-sm text-on-surface-variant" data-design-text-token="body-sm">${devices.length} emulated devices for web testing (${devices.filter((d) => d.platform === 'ios').length} iOS · ${devices.filter((d) => d.platform === 'android').length} Android${custom ? ` · ${custom} added by admins` : ''}) and ${lab.targets.length} native-app target(s) via Appium</p>
        </div>
        <div class="flex flex-wrap gap-gutter-sm">
          <button type="button" data-add-device data-requires="admin" class="${BTN}">${icon('add_to_queue')}Add new device</button>
          <button type="button" data-appium data-requires="admin" class="${BTN}">${icon('settings_remote')}Appium</button>
        </div>
      </header>

      <div class="flex flex-col gap-gutter-sm">
        <div class="flex flex-wrap items-center justify-between gap-gutter-sm">
          <h3 class="font-label text-label-lg text-on-surface">Mobile web · emulated devices <span class="font-mono text-mono-sm text-on-surface-variant">(${selected.size} selected, added to Run)</span></h3>
          <div class="flex flex-wrap gap-gutter-xs" data-quick>${QUICK.filter((id) => devices.some((d) => d.id === id)).map((id) => `<button type="button" data-quick-id="${id}" class="px-gutter-sm py-0.5 rounded-sm border font-mono text-mono-sm ${selected.has(id) ? 'border-primary text-primary bg-surface-container-high' : 'border-outline-variant text-on-surface-variant hover:text-on-surface'}">${esc(devices.find((d) => d.id === id).name)}</button>`).join('')}
            ${selected.size ? '<button type="button" data-clear class="px-gutter-sm py-0.5 rounded-sm font-mono text-mono-sm text-secondary hover:underline">Clear</button>' : ''}</div>
        </div>
        <div class="flex flex-wrap gap-gutter-sm items-center">
          <input data-f="q" value="${esc(filters.q)}" placeholder="Search devices (iPhone 17, Pixel, Fold…)" class="${INPUT} flex-1 min-w-48" aria-label="Search devices">
          <select data-f="platform" class="${INPUT}" aria-label="Platform"><option value="">All platforms</option><option value="ios" ${filters.platform === 'ios' ? 'selected' : ''}>iOS / iPadOS</option><option value="android" ${filters.platform === 'android' ? 'selected' : ''}>Android</option><option value="other" ${filters.platform === 'other' ? 'selected' : ''}>Other</option></select>
          <select data-f="form" class="${INPUT}" aria-label="Form factor"><option value="">All form factors</option>${['phone', 'tablet', 'foldable'].map((f) => `<option value="${f}" ${filters.form === f ? 'selected' : ''}>${f[0].toUpperCase() + f.slice(1)}s</option>`).join('')}</select>
          <label class="inline-flex items-center gap-gutter-xs font-label text-label-md text-on-surface"><input type="checkbox" data-f="landscape" ${filters.landscape ? 'checked' : ''} class="${CB}">Landscape variants</label>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-gutter-xs max-h-72 overflow-y-auto pr-gutter-xs" data-device-grid>
          ${list.map((d) => `<label data-device-row="${esc(d.id)}" class="flex items-center justify-between gap-gutter-sm p-gutter-sm rounded bg-surface-container-low border ${selected.has(d.id) ? 'border-primary' : 'border-outline-variant'} cursor-pointer">
            <span class="flex items-center gap-gutter-sm min-w-0">
              <span class="material-symbols-outlined text-[18px] text-secondary" aria-hidden="true">${FF_ICON[d.formFactor] ?? 'smartphone'}</span>
              <span class="flex flex-col min-w-0"><span class="font-label text-label-md text-on-surface truncate">${esc(d.name)}${d.source === 'custom' ? ' <span class="font-mono text-mono-sm text-primary">custom</span>' : ''}</span>
              <span class="font-mono text-mono-sm text-on-surface-variant">${d.descriptor.viewport.width}×${d.descriptor.viewport.height} @${d.descriptor.deviceScaleFactor}x · ${esc(d.engine)}</span></span>
            </span>
            <span class="flex items-center gap-gutter-xs">${d.source === 'custom' && can('admin') ? `<button type="button" data-del-device="${esc(d.id)}" aria-label="Remove ${esc(d.name)}" class="text-on-surface-variant hover:text-error">${icon('delete')}</button>` : ''}<input type="checkbox" data-device="${esc(d.id)}" ${selected.has(d.id) ? 'checked' : ''} class="${CB}"></span>
          </label>`).join('') || '<p class="font-body text-body-sm text-on-surface-variant p-gutter-sm">No devices match.</p>'}
        </div>
      </div>

      <div class="flex flex-col gap-gutter-sm border-t border-outline-variant pt-gutter-md">
        <div class="flex flex-wrap items-center justify-between gap-gutter-sm">
          <h3 class="font-label text-label-lg text-on-surface">Native app · Android &amp; iOS (Appium)</h3>
          <div class="flex flex-wrap gap-gutter-sm">
            <button type="button" data-refresh data-requires="run" class="${BTN}">${icon('refresh')}Find devices</button>
            <button type="button" data-upload data-requires="run" class="${BTN}">${icon('upload_file')}Upload app</button>
            <button type="button" data-installed data-requires="run" class="${BTN}">${icon('apps')}Installed app</button>
          </div>
        </div>
        <ul class="grid grid-cols-1 md:grid-cols-2 gap-x-gutter-lg gap-y-gutter-xs font-mono text-mono-sm text-on-surface-variant">
          ${['android', 'ios', 'appium', 'browserstack'].map((k) => `<li><span class="text-on-surface">${{ android: 'Android', ios: 'iOS', appium: 'Appium', browserstack: 'BrowserStack' }[k]}:</span> ${esc(lab.discovery?.[k] ?? '')}</li>`).join('')}
        </ul>
        <div class="grid grid-cols-1 md:grid-cols-12 gap-gutter-md items-end">
          <label class="md:col-span-5 flex flex-col gap-gutter-xs"><span class="font-label text-label-md text-on-surface-variant">App build</span>
            <select data-build class="${INPUT} w-full">${lab.builds.length ? lab.builds.map((b) => `<option value="${esc(b.id)}">${esc(b.name)} · ${b.platform}${b.kind === 'installed' ? ` · ${esc(b.appPackage ?? b.bundleId)}` : ` · ${Math.round((b.size ?? 0) / 1048576)} MB`}</option>`).join('') : '<option value="">Upload an app or register an installed one</option>'}</select></label>
          <label class="md:col-span-3 flex flex-col gap-gutter-xs"><span class="font-label text-label-md text-on-surface-variant">Suite</span>
            <select data-suite class="${INPUT} w-full"><option value="@smoke">Smoke</option><option value="@regression">Regression</option><option value="">All app tests</option></select></label>
          <div class="md:col-span-4 flex justify-end"><button type="button" data-run-app data-requires="run" class="${PRIMARY}">${icon('play_arrow')}Run app tests</button></div>
        </div>
        <input data-target-q placeholder="Filter targets (Pixel, iPhone 15, Galaxy…)" class="${INPUT}" aria-label="Filter app targets">
        <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-gutter-xs max-h-56 overflow-y-auto" data-targets>${targetRows('')}</div>
      </div>`;
    wire();
  }

  function targetRows(q) {
    const build = lab.builds.find((b) => b.id === $('[data-build]', host)?.value) ?? lab.builds[0];
    const list = lab.targets.filter((t) => (!build || t.platform === build.platform) && (!q || t.name.toLowerCase().includes(q.toLowerCase())));
    if (!lab.targets.length) return '<p class="font-body text-body-sm text-on-surface-variant p-gutter-sm">No emulators, simulators or cloud devices yet. Install the Android SDK (AVDs) or Xcode, or add BrowserStack secrets, then Find devices.</p>';
    return list.slice(0, 300).map((t) => `<label class="flex items-center justify-between gap-gutter-sm p-gutter-sm rounded bg-surface-container-low border border-outline-variant cursor-pointer">
      <span class="flex flex-col min-w-0"><span class="font-label text-label-md text-on-surface truncate">${esc(t.name)}</span>
      <span class="font-mono text-mono-sm text-on-surface-variant">${esc(t.platform)} · ${esc(t.kind)}${t.provider === 'browserstack' ? ' · BrowserStack' : ''}${t.state ? ` · ${esc(t.state)}` : ''}</span></span>
      <input type="checkbox" data-target="${esc(t.id)}" class="${CB}"></label>`).join('') || '<p class="font-body text-body-sm text-on-surface-variant p-gutter-sm">No targets for this app\'s platform.</p>';
  }

  function wire() {
    $$('[data-device]', host).forEach((cb) => cb.addEventListener('change', () => { cb.checked ? selected.add(cb.dataset.device) : selected.delete(cb.dataset.device); persist(); render(); }));
    $$('[data-quick-id]', host).forEach((b) => b.addEventListener('click', () => { const id = b.dataset.quickId; selected.has(id) ? selected.delete(id) : selected.add(id); persist(); render(); }));
    $('[data-clear]', host)?.addEventListener('click', () => { selected.clear(); persist(); render(); });
    const q = $('[data-f="q"]', host);
    q.addEventListener('input', () => { filters.q = q.value; const pos = q.selectionStart; render(); const n = $('[data-f="q"]', host); n.focus(); n.setSelectionRange(pos, pos); });
    $('[data-f="platform"]', host).addEventListener('change', (e) => { filters.platform = e.target.value; render(); });
    $('[data-f="form"]', host).addEventListener('change', (e) => { filters.form = e.target.value; render(); });
    $('[data-f="landscape"]', host).addEventListener('change', (e) => { filters.landscape = e.target.checked; render(); });
    $$('[data-del-device]', host).forEach((b) => b.addEventListener('click', async (e) => {
      e.preventDefault();
      try { await api(`/devices/${encodeURIComponent(b.dataset.delDevice)}`, { method: 'DELETE' }); selected.delete(b.dataset.delDevice); persist(); await load(); }
      catch (err) { toast(err.message, 'error'); }
    }));
    const tq = $('[data-target-q]', host);
    tq.addEventListener('input', () => { $('[data-targets]', host).innerHTML = targetRows(tq.value); });
    $('[data-build]', host).addEventListener('change', () => { $('[data-targets]', host).innerHTML = targetRows(tq.value); });
    $('[data-add-device]', host).addEventListener('click', (e) => !e.currentTarget.dataset.gated && addDevice());
    $('[data-appium]', host).addEventListener('click', (e) => !e.currentTarget.dataset.gated && appiumDialog());
    $('[data-refresh]', host).addEventListener('click', async (e) => {
      if (e.currentTarget.dataset.gated) return;
      e.currentTarget.disabled = true;
      try { const r = await api('/devices/lab/refresh', { method: 'POST' }); toast(`Found ${r.targets.length} app-testing target(s)`, 'success'); await load(); }
      catch (err) { toast(err.message, 'error'); render(); }
    });
    $('[data-upload]', host).addEventListener('click', (e) => !e.currentTarget.dataset.gated && uploadApp());
    $('[data-installed]', host).addEventListener('click', (e) => !e.currentTarget.dataset.gated && installedApp());
    $('[data-run-app]', host).addEventListener('click', async (e) => {
      if (e.currentTarget.dataset.gated) return;
      const buildId = $('[data-build]', host).value;
      const targets = $$('[data-target]', host).filter((c) => c.checked).map((c) => c.dataset.target);
      if (!buildId) return toast('Upload an app (.apk / .ipa) or register an installed app first.', 'error');
      if (!targets.length) return toast('Pick at least one device to run the app on.', 'error');
      const build = lab.builds.find((b) => b.id === buildId);
      const suite = $('[data-suite]', host).value;
      try {
        const r = await api('/runs/start', { method: 'POST', body: {
          envId: currentEnv?.() || undefined, app: { buildId, targets }, files: ['tests/mobile-app'], grep: suite || undefined,
          workers: Math.min(targets.length, 4), retries: 1, label: `App ${build.name} · ${targets.length} device(s)${suite ? ` · ${suite}` : ''}`, trigger: 'Device Lab',
        } });
        location.href = `../live-execution-trace/LiveExecutionTrace.html?run=${encodeURIComponent(r.id)}`;
      } catch (err) { toast(`App run not started: ${err.message}`, 'error'); }
    });
  }

  async function addDevice() {
    const like = devices.filter((d) => d.orientation === 'portrait');
    const pending = modal({
      title: 'Add a new device',
      subtitle: 'For a device launched after this Playwright release. Start from a similar device, then set its screen and user agent (from the maker\'s spec sheet or a real device\'s navigator.userAgent). Other admins are notified.',
      fields: [
        { name: 'base', label: 'Start from', type: 'select', value: 'iphone-17-pro', options: like.map((d) => ({ value: d.id, label: d.name })) },
        { name: 'name', label: 'Device name', required: true, placeholder: 'iPhone 18 Pro' },
        { name: 'platform', label: 'Platform', type: 'select', value: 'ios', options: [{ value: 'ios', label: 'iOS / iPadOS' }, { value: 'android', label: 'Android' }, { value: 'other', label: 'Other' }] },
        { name: 'formFactor', label: 'Form factor', type: 'select', value: 'phone', options: ['phone', 'tablet', 'foldable'].map((v) => ({ value: v, label: v })) },
        { name: 'width', label: 'CSS viewport width (px)', type: 'number', required: true },
        { name: 'height', label: 'CSS viewport height (px)', type: 'number', required: true },
        { name: 'deviceScaleFactor', label: 'Device pixel ratio', type: 'number', required: true },
        { name: 'engine', label: 'Browser engine', type: 'select', value: 'webkit', options: [{ value: 'webkit', label: 'WebKit (Safari)' }, { value: 'chromium', label: 'Chromium (Chrome / Samsung Internet)' }, { value: 'firefox', label: 'Firefox' }] },
        { name: 'userAgent', label: 'User agent', type: 'textarea', rows: 3, required: true },
      ],
      submitLabel: 'Add device',
      onSubmit: (v) => api('/devices', { method: 'POST', body: { ...v, width: Number(v.width), height: Number(v.height), deviceScaleFactor: Number(v.deviceScaleFactor) } }),
    });
    const overlay = $$('form[role="dialog"]').pop().parentElement;
    const fill = () => {
      const d = devices.find((x) => x.id === $('[name="base"]', overlay).value);
      if (!d) return;
      const set = (n, v) => { $(`[name="${n}"]`, overlay).value = v; };
      set('platform', d.platform === 'ios' || d.platform === 'android' ? d.platform : 'other'); set('formFactor', d.formFactor);
      set('width', d.descriptor.viewport.width); set('height', d.descriptor.viewport.height); set('deviceScaleFactor', d.descriptor.deviceScaleFactor);
      set('engine', d.engine); set('userAgent', d.descriptor.userAgent);
    };
    $('[name="base"]', overlay).addEventListener('change', fill);
    fill();
    const out = await pending;
    if (out) { toast(`${out.name} added. Admins were notified.`, 'success'); selected.add(out.id); persist(); await load(); }
  }

  async function uploadApp() {
    const out = await modal({
      title: 'Upload an app',
      subtitle: 'Android: .apk (or .aab for BrowserStack). iOS: .ipa for real devices / BrowserStack, or a zipped .app for simulators. Stored on the control plane; uploaded to BrowserStack on first use.',
      extra: '<input type="file" accept=".apk,.aab,.ipa,.zip" class="font-mono text-mono-sm text-on-surface" aria-label="App file">',
      submitLabel: 'Upload',
      onSubmit: async (_v, ui) => {
        const f = $('input[type="file"]', ui.overlay).files?.[0];
        if (!f) throw new Error('Choose a file');
        const res = await fetch(`/api/apps/upload?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f, headers: { 'content-type': 'application/octet-stream' } });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error ?? `Upload failed (${res.status})`);
        return data;
      },
    });
    if (out) { toast(`${out.name} uploaded (${out.platform})`, 'success'); await load(); }
  }

  async function installedApp() {
    const out = await modal({
      title: 'Register an installed app',
      subtitle: 'Test an app that is already on the device (or a system app) without uploading a binary.',
      fields: [
        { name: 'name', label: 'Name', required: true, placeholder: 'Settings' },
        { name: 'platform', label: 'Platform', type: 'select', value: 'android', options: [{ value: 'android', label: 'Android' }, { value: 'ios', label: 'iOS' }] },
        { name: 'appPackage', label: 'Android package', placeholder: 'com.android.settings' },
        { name: 'appActivity', label: 'Android launch activity (optional)', placeholder: '.Settings' },
        { name: 'bundleId', label: 'iOS bundle id', placeholder: 'com.apple.Preferences' },
      ],
      submitLabel: 'Save',
      onSubmit: (v) => api('/apps', { method: 'POST', body: v }),
    });
    if (out) { toast(`${out.name} registered`, 'success'); await load(); }
  }

  async function appiumDialog() {
    const st = await api('/appium');
    const status = await api('/devices/lab');
    const drivers = Object.entries(st.drivers).map(([n, d]) => `<li class="flex items-center justify-between gap-gutter-sm"><span class="font-mono text-mono-sm text-on-surface">${esc(n)} ${d.installed ? `<span class="px-gutter-sm py-0.5 rounded-sm ${BADGE.pass}">v${esc(d.version)}</span>` : `<span class="px-gutter-sm py-0.5 rounded-sm ${BADGE.idle}">not installed</span>`}</span><button type="button" data-driver="${esc(n)}" class="${BTN}">${d.installed ? 'Update' : 'Install'}</button></li>`).join('');
    const pending = modal({
      title: 'Appium',
      subtitle: `Appium ${esc(st.version ?? '(not installed)')} · ${st.running ? `<b>running</b> at ${esc(st.url)}` : 'stopped'}. TestForge can run Appium for you on this host, or use an Appium server you run elsewhere.`,
      wide: true,
      fields: [
        { name: 'appiumUrl', label: 'Appium server URL used for local devices', value: status.settings.appiumUrl },
        { name: 'androidSdk', label: 'Android SDK folder (if ANDROID_HOME is not set)', value: status.settings.androidSdk, placeholder: 'C:\\Users\\you\\AppData\\Local\\Android\\Sdk' },
        { name: 'browserstack', label: 'Use BrowserStack App Automate (secrets BROWSERSTACK_USERNAME / BROWSERSTACK_ACCESS_KEY)', type: 'checkbox', value: status.settings.browserstack },
      ],
      extra: `<div class="flex flex-col gap-gutter-sm"><span class="font-label text-label-md text-on-surface-variant">Drivers</span><ul class="flex flex-col gap-gutter-xs">${drivers}</ul>
        <div class="flex gap-gutter-sm"><button type="button" data-appium-start class="${BTN}">${icon('play_arrow')}${st.running ? 'Restart' : 'Start'} managed Appium</button><button type="button" data-appium-stop class="${BTN}" ${st.running ? '' : 'disabled'}>${icon('stop')}Stop</button></div>
        <pre class="p-gutter-sm rounded bg-surface-container-low border border-outline-variant font-mono text-mono-sm text-on-surface-variant max-h-40 overflow-auto whitespace-pre-wrap" data-appium-log>${esc(st.log.join('\n'))}</pre></div>`,
      submitLabel: 'Save settings',
      onSubmit: (v) => api('/devices/lab/settings', { method: 'PATCH', body: v }),
    });
    const o = $$('form[role="dialog"]').pop().parentElement;
    const logEl = $('[data-appium-log]', o);
    $$('[data-driver]', o).forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true; b.textContent = 'Installing… (a few minutes)';
      try { const r = await api(`/appium/drivers/${b.dataset.driver}`, { method: 'POST' }); logEl.textContent = r.log.join('\n'); b.textContent = 'Installed'; toast(`${b.dataset.driver} ready`, 'success'); }
      catch (err) { b.textContent = 'Failed'; toast(err.message, 'error'); }
    }));
    $('[data-appium-start]', o).addEventListener('click', async (e) => {
      e.currentTarget.disabled = true;
      try { if (st.running) await api('/appium/stop', { method: 'POST' }); const r = await api('/appium/start', { method: 'POST', body: {} }); logEl.textContent = r.log.join('\n'); toast(`Appium running at ${r.url}`, 'success'); $('[name="appiumUrl"]', o).value = r.url; }
      catch (err) { toast(err.message, 'error'); }
      e.currentTarget.disabled = false;
    });
    $('[data-appium-stop]', o).addEventListener('click', async () => { await api('/appium/stop', { method: 'POST' }); toast('Appium stopped'); });
    if (await pending) { toast('Device Lab settings saved', 'success'); await load(); }
  }

  onMessage((msg) => { if (msg.channel === 'global' && msg.event.type === 'notification:new' && msg.event.kind === 'device') load().catch(() => undefined); });
  if (location.hash === '#device-lab') setTimeout(() => host.scrollIntoView({ behavior: 'smooth' }), 300);
  await load();
  return { selected: () => [...selected] };
}

