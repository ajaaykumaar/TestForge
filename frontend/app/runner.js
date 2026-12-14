import { $, $$, api, byText, copyText, esc, fmtMs, hydrateShell, qs, requires, setBadge, BADGE, toast } from './core.js';
import { mountAgents } from './agents.js';
import { mountExplore } from './explore.js';
import { mountDeviceLab } from './devices.js';

const TYPE_IDS = ['smoke', 'sanity', 'e2e', 'regression', 'api', 'visual', 'a11y', 'perf', 'crossbrowser'];
const BROWSER_IDS = ['chromium', 'firefox', 'webkit', 'mobile-chrome', 'mobile-safari', 'chrome', 'edge'];
const STORE_KEY = 'tf.runner.selection';

const el = {
  targetUrl: $('#target-url'), envSelect: $('#env-select'), slider: $('#workers-slider'), workersVal: $('#workers-val'),
  headless: $('#mode-headless'), headed: $('#mode-headed'), retries: $('#retries-select'),
  typesCount: $('#selected-types-count'), browsersCount: $('#selected-browsers-count'), matrix: $('#matrix-summary'),
  cli: $('#cli-preview'), copy: $('#copy-cli-btn'), presetStatus: $('#preset-status'),
  auth: byText('span', 'Auth State: Valid'),
  estimate: byText('span', 'Est. 4m 10s'),
  run: requires(byText('a', 'Run Selected Suite', document, { starts: true }) ?? $$('a').find((a) => a.textContent.includes('Run Selected Suite')), 'run'),
};

// Tag every type checkbox with its id, then add "Security" using the same card component.
const typeCbs = $$('.test-type-cb');
typeCbs.forEach((cb, i) => { cb.dataset.type = TYPE_IDS[i]; });
const crossLabel = typeCbs[8].closest('label');
const secLabel = crossLabel.cloneNode(true);
crossLabel.classList.remove('sm:col-span-2');
secLabel.classList.remove('sm:col-span-2');
const secCb = secLabel.querySelector('input');
secCb.dataset.type = 'security';
secLabel.querySelector('[data-design-text-token="label-lg"]').textContent = 'Security (Cookies, CSP, XSS)';
crossLabel.before(secLabel);
// Integration and Health use the same card component.
for (const [type, label] of [['integration', 'Integration (UI ↔ API)'], ['health', 'Daily Health (read-only)']]) {
  const card = secLabel.cloneNode(true);
  card.querySelector('input').dataset.type = type;
  card.querySelector('input').checked = false;
  card.querySelector('[data-design-text-token="label-lg"]').textContent = label;
  crossLabel.after(card);
}
const allTypeCbs = () => $$('.test-type-cb');
// Branded browsers (installed Google Chrome / Microsoft Edge, stable channel): cloned from the design's last browser card.
{
  const cards = $$('.browser-cb').map((cb) => cb.closest('label'));
  let after = cards[cards.length - 1];
  for (const [name, note] of [['Google Chrome', 'branded · stable channel'], ['Microsoft Edge', 'branded · stable channel']]) {
    const card = cards[0].cloneNode(true);
    const spans = card.querySelectorAll('span.flex.flex-col > span');
    spans[0].textContent = name;
    spans[1].textContent = note;
    card.querySelector('input').checked = false;
    after.after(card);
    after = card;
  }
}
const browserCbs = $$('.browser-cb');
browserCbs.forEach((cb, i) => { cb.dataset.browser = BROWSER_IDS[i]; });

let headed = false;
let deviceLab = null; // Device Lab: emulated devices added to the Run
let envs = [];
let catalog = null;
let avgTestMs = 2500;
const grep = qs('grep') || '';

function selection() {
  return {
    envId: el.envSelect.value,
    targetUrl: el.targetUrl.value.trim(),
    types: allTypeCbs().filter((c) => c.checked).map((c) => c.dataset.type),
    browsers: browserCbs.filter((c) => c.checked).map((c) => c.dataset.browser),
    workers: Number(el.slider.value),
    retries: Number(el.retries.value),
    headed,
    grep: grep || undefined,
    devices: deviceLab?.selected() ?? [],
  };
}

function specCount(type) {
  return catalog ? catalog.typeCounts[type] ?? 0 : 0;
}

function render() {
  const s = selection();
  const specs = catalog
    ? catalog.tests.filter((t) => s.types.some((ty) => t.tags.includes('@' + ty)) && (!grep || new RegExp(grep).test(t.tags.join(' ') + ' ' + t.title))).length
    : 0;
  const targets = s.browsers.length + s.devices.length + (s.types.includes('api') ? 1 : 0);
  el.typesCount.textContent = `${s.types.length} selected`;
  el.browsersCount.textContent = `${s.browsers.length} active${s.devices.length ? ` + ${s.devices.length} device(s)` : ''}`;
  el.matrix.textContent = catalog ? `${specs} specs × ${s.browsers.length + s.devices.length} targets = ${(specs * Math.max(1, s.browsers.length + s.devices.length)).toLocaleString()} jobs` : 'Loading catalog…';
  const tags = s.types.map((t) => '@' + t).join('|');
  const grepArg = [tags && `(${tags})`, grep].filter(Boolean).join(' + ');
  el.cli.textContent = `BASE_URL=${s.targetUrl} npx playwright test${grepArg ? ` --grep "${grepArg}"` : ''} ${[...s.browsers, ...s.devices.map((d) => `device-${d}`)].map((b) => `--project=${b}`).join(' ')}${s.types.includes('api') ? ' --project=api' : ''} --workers=${s.workers} --retries=${s.retries}${headed ? ' --headed' : ''}`;
  if (el.estimate) el.estimate.textContent = catalog ? `Est. ${fmtMs((specs * Math.max(1, targets) * avgTestMs) / s.workers)}` : 'Est. —';
  el.workersVal.textContent = `${s.workers} / 8`;
  for (const cb of allTypeCbs()) {
    const label = cb.closest('label').querySelector('.tabular-nums');
    if (label && catalog) label.textContent = `${specCount(cb.dataset.type)} specs`;
  }
  localStorage.setItem(STORE_KEY, JSON.stringify(s));
}

function renderAuth() {
  const env = envs.find((e) => e.id === el.envSelect.value);
  if (!el.auth) return;
  if (!env) return setBadge(el.auth, 'Auth State: Ad-hoc', BADGE.idle);
  const withCreds = env.auth.filter((a) => env.credentials[a.role]);
  if (!withCreds.length) return setBadge(el.auth, 'Auth State: Anonymous', BADGE.info);
  const valid = withCreds.every((a) => a.valid);
  setBadge(el.auth, valid ? 'Auth State: Valid' : 'Auth State: Refresh on run', valid ? BADGE.pass : BADGE.flaky);
}

function setMode(isHeaded) {
  headed = isHeaded;
  const on = 'px-gutter-md py-1 rounded-sm bg-surface-container-high text-on-surface font-mono text-mono-sm';
  const off = 'px-gutter-md py-1 rounded-sm text-on-surface-variant hover:text-on-surface font-mono text-mono-sm';
  el.headed.className = isHeaded ? on : off;
  el.headless.className = isHeaded ? off : on;
  render();
}

const PRESETS = {
  'pr-fast': { types: ['smoke', 'sanity', 'api'], browsers: ['chromium'], workers: 6, retries: 1, label: 'PR Fast Gate' },
  'full-nightly': { types: [...TYPE_IDS, 'security', 'integration'], browsers: BROWSER_IDS, workers: 4, retries: 2, label: 'Full Nightly' },
  'visual-a11y': { types: ['visual', 'a11y'], browsers: ['chromium', 'webkit', 'mobile-safari'], workers: 4, retries: 1, label: 'Visual + WCAG Audit' },
};
function applyPreset(id, btn) {
  const p = PRESETS[id];
  $$('.preset-btn').forEach((b) => { b.className = 'preset-btn px-gutter-md py-1 rounded bg-surface-container border border-outline-variant text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high font-label text-label-md transition-colors duration-state-change'; });
  if (btn) btn.className = 'preset-btn px-gutter-md py-1 rounded bg-surface-container-high border border-primary/50 text-on-surface font-label text-label-md transition-colors duration-state-change';
  allTypeCbs().forEach((c) => { c.checked = p.types.includes(c.dataset.type); });
  browserCbs.forEach((c) => { c.checked = p.browsers.includes(c.dataset.browser); });
  el.slider.value = p.workers;
  el.retries.value = String(p.retries);
  el.presetStatus.textContent = `Active: ${p.label}`;
  render();
}

async function init() {
  hydrateShell();
  envs = await api('/environments').catch(() => []);
  el.envSelect.innerHTML = envs.map((e) => `<option value="${esc(e.id)}">${esc(e.name)}${e.readOnly ? ' (read-only)' : ''}</option>`).join('') + '<option value="">Ad-hoc URL</option>';

  const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
  const envId = qs('env') ?? saved?.envId ?? envs[0]?.id ?? '';
  el.envSelect.value = envs.some((e) => e.id === envId) ? envId : envs[0]?.id ?? '';
  el.targetUrl.value = saved?.envId === el.envSelect.value && saved?.targetUrl ? saved.targetUrl : envs.find((e) => e.id === el.envSelect.value)?.baseURL ?? '';
  if (saved) {
    allTypeCbs().forEach((c) => { c.checked = saved.types.includes(c.dataset.type); });
    browserCbs.forEach((c) => { c.checked = saved.browsers.includes(c.dataset.browser); });
    el.slider.value = saved.workers;
    el.retries.value = String(saved.retries);
    headed = !!saved.headed;
    el.presetStatus.textContent = 'Active: Last used';
  } else {
    secCb.checked = true;
  }
  if (grep) el.presetStatus.textContent = `Scope: ${grep}`;
  setMode(headed);
  renderAuth();

  $$('.preset-btn').forEach((b) => b.addEventListener('click', () => applyPreset(b.dataset.preset, b)));
  el.envSelect.addEventListener('change', () => {
    const env = envs.find((e) => e.id === el.envSelect.value);
    if (env) el.targetUrl.value = env.baseURL;
    renderAuth();
    render();
  });
  el.targetUrl.addEventListener('input', render);
  el.retries.addEventListener('change', render);
  el.slider.addEventListener('input', render);
  el.headless.addEventListener('click', () => setMode(false));
  el.headed.addEventListener('click', () => setMode(true));
  allTypeCbs().forEach((c) => c.addEventListener('change', render));
  browserCbs.forEach((c) => c.addEventListener('change', render));
  el.copy.addEventListener('click', async () => {
    const ok = await copyText(el.cli.textContent);
    el.copy.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { el.copy.textContent = 'Copy CLI'; }, 1200);
  });

  el.run.addEventListener('click', async (e) => {
    e.preventDefault();
    const s = selection();
    if (!s.types.length) return toast('Select at least one test type.', 'error');
    // Emulated Device Lab profiles are targets too: a device-only run is valid (mobile web on devices).
    if (!s.browsers.length && !s.devices.length && !(s.types.length === 1 && s.types[0] === 'api')) return toast('Select at least one browser, viewport or Device Lab device.', 'error');
    const env = envs.find((x) => x.id === s.envId);
    const body = { ...s, envId: s.envId || undefined, targetUrl: env && env.baseURL === s.targetUrl ? undefined : s.targetUrl };
    try {
      const run = await api('/runs/start', { method: 'POST', body });
      location.href = `../live-execution-trace/LiveExecutionTrace.html?run=${encodeURIComponent(run.id)}`;
    } catch (err) {
      toast(`Run not started: ${err.message}`, 'error');
    }
  });

  render();
  mountDeviceLab({ anchor: el.run.closest('section'), onChange: render, currentEnv: () => el.envSelect.value })
    .then((lab) => { deviceLab = lab; render(); })
    .catch((e) => toast(`Device Lab unavailable: ${e.message}`, 'error'));
  mountExplore({ anchor: el.run.closest('section'), currentEnv: () => el.envSelect.value, environments: envs });
  mountAgents({ anchor: el.run.closest('section'), runButton: el.run, selection, environments: envs })
    .catch((e) => toast(`QA agents unavailable: ${e.message}`, 'error'));
  try {
    catalog = await api('/catalog');
    const recent = await api('/runs?limit=20');
    const done = recent.filter((r) => r.total && r.durationMs);
    if (done.length) avgTestMs = done.reduce((s, r) => s + (r.durationMs * r.workers) / r.total, 0) / done.length;
    if (catalog.errors?.length) toast(`Catalog has load errors:\n${catalog.errors[0].slice(0, 300)}`, 'error');
  } catch (e) {
    toast(`Could not list specs: ${e.message}`, 'error');
  }
  render();
}

init();
