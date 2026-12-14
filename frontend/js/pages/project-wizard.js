// New project wizard: 1 app type → 2 tools & framework → 3 details. One card, no page scroll.
import { $, $$, api, html, icon, render, on, formValues, busy, toast } from '../lib.js';
import { state, putProject, can } from '../state.js';

const TYPES = [
  { id: 'web', platforms: ['web'], icon: 'language', title: 'Web app', text: 'Browser-based application. Playwright, Selenium, Cypress or WebdriverIO.' },
  { id: 'android', platforms: ['android'], icon: 'android', title: 'Android app', text: 'Native or hybrid Android app on emulators, USB devices or BrowserStack. Appium.' },
  { id: 'ios', platforms: ['ios'], icon: 'phone_iphone', title: 'iOS app', text: 'Native or hybrid iOS app on simulators (macOS host) or BrowserStack. Appium.' },
  { id: 'mobile', platforms: ['android', 'ios'], icon: 'devices', title: 'Android + iOS', text: 'One cross-platform app (React Native, Flutter, …) tested on both. Appium.' },
];
export const TOOLS = {
  playwright: { name: 'Playwright', icon: 'theater_comedy', text: 'Runs in TestForge. Fast, auto-waiting, all browsers, traces.', badge: 'Recommended' },
  selenium: { name: 'Selenium WebDriver', icon: 'web', text: 'Exported as Java + Cucumber-JVM + TestNG (or TypeScript).' },
  cypress: { name: 'Cypress', icon: 'speed', text: 'Exported with @badeball/cypress-cucumber-preprocessor.' },
  webdriverio: { name: 'WebdriverIO', icon: 'integration_instructions', text: 'Exported with @wdio/cucumber-framework.' },
  appium: { name: 'Appium', icon: 'smartphone', text: 'UiAutomator2 (Android) and XCUITest (iOS) drivers. Runs in TestForge.' },
};
const TYPE_LABEL = { story: 'Story-wise', smoke: 'Smoke', sanity: 'Sanity', regression: 'Regression', e2e: 'End-to-end', api: 'API', a11y: 'Accessibility', perf: 'Performance', security: 'Security', visual: 'Visual', crossbrowser: 'Cross-browser', integration: 'Integration' };
export { TYPE_LABEL };

export default async function wizard(root, ctx) {
  if (!can('admin')) { render(root, html`${ctx.head('New project')}<div class="callout warning">${icon('lock')}<span>Only admins create projects. Ask an admin to create one and give you access.</span></div>`); return; }
  ctx.fill();
  const meta = await api('/projects/meta');
  const s = { step: 1, type: null, tool: null, language: null, bdd: true };
  render(root, html`${ctx.head('Set up a new project', 'Pick the type of app first. Navigation, tools and test generation follow from it.')}
    <div class="card" style="max-width:1080px;width:100%;max-height:100%"><div class="stepper" style="border-radius:8px 8px 0 0;border:0;border-bottom:1px solid var(--outline-variant)">
      <a href="javascript:void 0" data-step="1"><span class="n">1</span>Type of app</a><a href="javascript:void 0" data-step="2"><span class="n">2</span>Tools & framework</a><a href="javascript:void 0" data-step="3"><span class="n">3</span>Project details</a></div>
      <form class="card-body scroll" data-body novalidate></form>
      <div class="card-foot"><span class="muted body-sm grow" data-summary></span><button class="btn ghost" data-back type="button">Back</button><button class="btn primary" data-next type="button">Continue</button></div></div>`);
  const body = $('[data-body]', root);
  const summary = () => {
    const t = TYPES.find((x) => x.id === s.type);
    $('[data-summary]', root).textContent = [t?.title, s.tool && TOOLS[s.tool].name, s.tool && (s.bdd ? 'Cucumber BDD' : 'Plain specs')].filter(Boolean).join(' · ');
  };

  const draw = () => {
    $$('[data-step]', root).forEach((a) => (+a.dataset.step === s.step ? a.setAttribute('aria-current', 'step') : a.removeAttribute('aria-current')));
    $('[data-back]', root).hidden = s.step === 1;
    $('[data-next]', root).textContent = s.step === 3 ? 'Create project' : 'Continue';
    summary();
    if (s.step === 1) {
      render(body, html`<div class="grid g4">${TYPES.map((t) => html`<div class="choice ${s.type === t.id ? 'on' : ''}" data-type="${t.id}" role="radio" aria-checked="${s.type === t.id}" tabindex="0" style="flex-direction:column">
        <span class="brand-mark" style="width:36px;height:36px">${icon(t.icon)}</span><span class="h-sm">${t.title}</span><span class="muted body-sm">${t.text}</span></div>`)}</div>
        <div class="callout info" style="margin-top:16px">${icon('info')}<span>The app type is fixed after creation: the left navigation shows <b>Web testing</b> for web projects and <b>Mobile testing › Android / iOS</b> for mobile projects. Create one project per app.</span></div>`);
    } else if (s.step === 2) {
      const mobile = s.type !== 'web';
      const tools = mobile ? meta.mobileTools : meta.webTools;
      const all = ['playwright', 'selenium', 'cypress', 'webdriverio', 'appium'];
      render(body, html`<div class="col gap-lg"><div class="col gap-sm"><span class="label-lg">Automation tool</span>
        <div class="grid g5">${all.map((id) => { const t = TOOLS[id]; const ok = tools.includes(id); return html`<div class="choice ${s.tool === id ? 'on' : ''} ${ok ? '' : 'disabled'}" data-tool="${ok ? id : ''}" tabindex="${ok ? 0 : -1}" style="flex-direction:column" title="${ok ? '' : mobile ? 'Mobile projects use Appium' : 'Appium is for mobile app projects'}">
          <div class="row">${icon(t.icon)}<span class="h-sm grow">${t.name}</span>${t.badge && ok ? html`<span class="badge pass">${t.badge}</span>` : ''}</div><span class="muted body-sm">${t.text}</span></div>`; })}</div>
        ${!mobile && s.tool && s.tool !== 'playwright' ? html`<div class="callout info">${icon('info')}<span>Feature files are tool-agnostic. TestForge executes them with its built-in Playwright engine and generates <b>${TOOLS[s.tool].name}</b> step definitions for you to export and run in your own pipeline.</span></div>` : ''}</div>
        <div class="grid g2"><div class="field"><label>Language</label><select class="select" name="language">${(meta.languages[s.tool] || ['typescript']).map((l) => html`<option ${l === s.language ? 'selected' : ''} value="${l}">${l === 'java' ? 'Java' : 'TypeScript'}</option>`)}</select></div>
        <label class="choice ${s.bdd ? 'on' : ''}" style="align-items:center"><span class="col grow" style="gap:2px"><span class="h-sm">Cucumber BDD framework</span><span class="muted body-sm">Gherkin .feature files + step definitions + page objects (default)</span></span><span class="switch"><input type="checkbox" name="bdd" ${s.bdd ? 'checked' : ''}><span></span></span></label></div></div>`);
    } else {
      const mobile = s.type !== 'web';
      const plats = TYPES.find((t) => t.id === s.type).platforms;
      render(body, html`<div class="grid g3">
        <div class="field"><label>Project name *</label><input class="input" name="name" required placeholder="Shop checkout" value="${s.name ?? ''}"></div>
        <div class="field"><label>Key *</label><input class="input mono" name="key" required placeholder="SHOP" maxlength="10" value="${s.key ?? ''}"><span class="hint">Prefix for test case ids (SHOP-TC-0001)</span></div>
        ${mobile ? html`${plats.includes('android') ? html`<div class="field"><label>Android package</label><input class="input mono" name="androidPackage" placeholder="com.acme.shop"></div>` : ''}
          ${plats.includes('ios') ? html`<div class="field"><label>iOS bundle id</label><input class="input mono" name="iosBundleId" placeholder="com.acme.shop"></div>` : ''}`
        : html`<div class="field"><label>Base URL *</label><input class="input mono" name="baseUrl" required placeholder="https://staging.acme.dev" value="${s.baseUrl ?? ''}"></div>`}
        <div class="field" style="grid-column:1/-1"><label>Description</label><input class="input" name="description" placeholder="What the app does and who uses it (helps AI generate better test cases)"></div>
        <div class="field" style="grid-column:1/-1"><span class="label">Types of testing used</span><div class="row wrap gap-md">${meta.testTypes.filter((t) => !mobile || !['crossbrowser', 'visual'].includes(t)).map((t) => html`<label class="check"><input type="checkbox" name="testTypes[]" value="${t}" ${['story', 'smoke', 'sanity', 'regression', 'e2e'].includes(t) ? 'checked' : ''}> ${TYPE_LABEL[t] ?? t}</label>`)}</div></div>
        <div class="field"><label>Board</label><select class="select" name="trackerKind"><option value="">Link later</option><option value="jira">Jira</option><option value="github-issues">GitHub Issues</option></select></div>
        <div class="field"><label>Jira project key / GitHub repo</label><input class="input mono" name="trackerRef" placeholder="SHOP or acme/shop"></div>
        <div class="field"><label>Code repository for PRs</label><input class="input mono" name="repoName" placeholder="acme/shop-tests"></div>
      </div>`);
    }
  };
  const readStep = () => { if (s.step === 2) { const v = formValues(body); s.language = v.language; s.bdd = v.bdd; } if (s.step === 3) Object.assign(s, formValues(body)); };

  on(root, 'click', '[data-type]', (_e, el) => { s.type = el.dataset.type; s.tool = s.type === 'web' ? (s.tool && s.tool !== 'appium' ? s.tool : 'playwright') : 'appium'; s.language = null; draw(); });
  on(root, 'click', '[data-tool]', (_e, el) => { if (!el.dataset.tool) return; readStep(); s.tool = el.dataset.tool; s.language = null; draw(); });
  on(root, 'change', '[name=bdd],[name=language]', () => { readStep(); draw(); });
  on(root, 'keydown', '[data-type],[data-tool]', (e, el) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); } });
  on(root, 'click', '[data-step]', (_e, el) => { const n = +el.dataset.step; if (n < s.step || (n === 2 && s.type) || (n === 3 && s.type && s.tool)) { readStep(); s.step = n; draw(); } });
  $('[data-back]', root).onclick = () => { readStep(); s.step--; draw(); };
  $('[data-next]', root).onclick = async (e) => {
    if (s.step === 1) { if (!s.type) return toast('Choose the type of app.', 'warning'); s.step = 2; return draw(); }
    if (s.step === 2) { readStep(); s.step = 3; return draw(); }
    readStep();
    const plats = TYPES.find((t) => t.id === s.type).platforms;
    const tracker = s.trackerKind ? { kind: s.trackerKind, ...(s.trackerKind === 'jira' ? { projectKey: s.trackerRef } : { repo: s.trackerRef }) } : {};
    const p = await busy(e.currentTarget, () => api('/projects', { method: 'POST', body: {
      name: s.name, key: s.key, description: s.description, platforms: plats, tool: s.tool, language: s.language, bdd: s.bdd, baseUrl: s.baseUrl,
      app: { androidPackage: s.androidPackage, iosBundleId: s.iosBundleId }, testTypes: s.testTypes, tracker, repo: s.repoName ? { name: s.repoName } : {},
    } }), (r) => `Project ${r.name} created`);
    if (p) { putProject(p, true); ctx.navigate(p.platforms.includes('web') ? '/web/generate' : `/mobile/${p.platforms[0]}/devices`); }
  };
  draw();
  if (!state.projects.length) toast('Create your first project to get started.', 'info');
}
