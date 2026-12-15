// Boot + shell + hash router for the TestForge QA workspace.
import { $, $$, api, html, icon, render, on, toast, menu, initials, listen, onUnauthorized, startSocket, onSocket, empty, loading, esc, formValues } from './lib.js';
import { state, loadSession, loadProjects, setProject, can } from './state.js';
import { buildNav, navIndex } from './nav.js';
import { match } from './routes.js';

const root = document.getElementById('app');
const COLLAPSE_KEY = 'tf.nav.collapsed';
let cleanup = null;
let navGroups = [];
let chatOpen = localStorage.getItem('tf.chat') === '1';

// ── Boot ───────────────────────────────────────────────────
async function boot() {
  let auth;
  try { auth = await loadSession(); }
  catch { return render(root, html`<div class="auth-wrap">${empty('cloud_off', 'Control plane unreachable', 'The TestForge server did not answer. Check that it is running and reload.')}</div>`); }
  if (auth.setupRequired) return setupScreen();
  if (!auth.authenticated) return loginScreen(auth);
  onUnauthorized(() => location.reload());
  await loadProjects().catch((e) => toast(e.message, 'error'));
  startSocket();
  if (!state.projects.length) { location.hash = '#/projects/new'; }
  shell();
  window.addEventListener('hashchange', route);
  listen('project', () => { renderNav(); route(); });
  // Run status changes arrive as global run:summary events; refresh the nav badges at most every 3s.
  const seen = new Map();
  let pending;
  onSocket((m) => {
    if (m.channel === 'global' && m.event?.type === 'notification:new') { refreshBell(); return; }
    if (m.channel !== 'global' || m.event?.type !== 'run:summary') return;
    const r = m.event.run;
    if (seen.get(r.id) === r.status) return;
    seen.set(r.id, r.status);
    clearTimeout(pending);
    pending = setTimeout(refreshCounts, 3000);
  });
  refreshCounts();
  route();
}

// ── Auth screens ───────────────────────────────────────────
function authFrame(title, sub, body) {
  render(root, html`<div class="auth-wrap"><div class="auth-card col gap-lg">
    <div class="row gap-md"><div class="brand-mark">${icon('terminal')}</div><div class="col gap-xs" style="gap:0"><span class="h-md">TestForge QA</span><span class="muted body-sm">QA control plane</span></div></div>
    <form class="card" novalidate><div class="card-body col gap-md"><div class="col gap-xs"><h1 class="h-md">${title}</h1><p class="muted body-sm" style="margin:0">${sub}</p></div>${body}
      <div class="callout error" data-err hidden>${icon('error')}<div class="grow" data-err-text></div></div></div></form></div></div>`);
  const form = $('form', root);
  const fail = (m) => { $('[data-err]', form).hidden = false; $('[data-err-text]', form).textContent = m; };
  return { form, fail };
}

const SSO_ICON = { google: 'account_circle', entra: 'domain', okta: 'shield_person', oidc: 'key' };

async function loginScreen(auth) {
  const tokenMode = location.hash.includes('token');
  const sso = await api('/auth/sso').catch(() => ({ providers: [], passwordLogin: 'all' }));
  // A failed single sign-on comes back as /?sso_error=…: show it once, then tidy the address bar.
  const ssoError = new URLSearchParams(location.search).get('sso_error');
  if (ssoError) history.replaceState(null, '', location.pathname + location.hash);
  const next = encodeURIComponent(location.hash && !location.hash.includes('token') ? `/${location.hash}` : '/#/dashboard');
  const ssoButtons = sso.providers.length && !tokenMode ? html`<div class="col gap-sm">${sso.providers.map((p) => html`<a class="btn ${sso.passwordLogin === 'admins' ? 'primary' : ''}" style="justify-content:center" href="/api/auth/sso/${encodeURIComponent(p.id)}/start?next=${next}">${icon(SSO_ICON[p.kind] ?? 'key', 'sm')} Sign in with ${p.name}</a>`)}</div>` : '';
  const passwordFields = html`<div class="field"><label for="un">Username or email</label><input id="un" class="input" name="username" autocomplete="username" required></div>
      <div class="field"><label for="pw">Password</label><input id="pw" class="input" type="password" name="password" autocomplete="current-password" required></div>
      <button class="btn ${sso.providers.length && sso.passwordLogin === 'admins' ? '' : 'primary'}" type="submit">Sign in</button>`;
  const { form, fail } = authFrame('Sign in', tokenMode ? 'Use a service access token (CI / automation accounts).' : sso.providers.length ? 'Use your organization account, or the username and password your admin gave you.' : 'Sign in with the account your admin created for you.', tokenMode
    ? html`<div class="field"><label for="tk">Access token</label><input id="tk" class="input mono" type="password" name="token" autocomplete="off" required></div>
      <button class="btn primary" type="submit">Sign in</button><a class="body-sm" href="#/">Use username and password</a>`
    : html`${ssoButtons}${sso.providers.length ? (sso.passwordLogin === 'admins'
        ? html`<details class="col gap-md"><summary class="body-sm muted" style="cursor:pointer">Admin sign-in with a password</summary><div class="col gap-md" style="margin-top:12px">${passwordFields}</div></details>`
        : html`<div class="row gap-sm muted body-sm"><hr class="grow" style="border:0;border-top:1px solid var(--outline-variant)">or<hr class="grow" style="border:0;border-top:1px solid var(--outline-variant)"></div>${passwordFields}`) : passwordFields}
      ${auth.tokensEnabled ? html`<a class="body-sm" href="#/token">Use an access token instead</a>` : ''}`);
  if (ssoError) fail(ssoError);
  window.onhashchange = () => location.reload();
  if (!sso.providers.length || tokenMode) $('input', form)?.focus();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/auth/login', { method: 'POST', body: formValues(form) }); location.hash = '#/dashboard'; location.reload(); }
    catch (err) { fail(err.message); }
  });
}

function setupScreen() {
  const { form, fail } = authFrame('Create the administrator', 'First run: create the admin account. Admins add QA users and viewers from the Admin console.', html`
    <div class="grid g2"><div class="field"><label for="n">Full name</label><input id="n" class="input" name="name" required></div>
    <div class="field"><label for="u">Username</label><input id="u" class="input" name="username" autocomplete="username" required></div></div>
    <div class="field"><label for="em">Email</label><input id="em" class="input" type="email" name="email"></div>
    <div class="field"><label for="p1">Password</label><input id="p1" class="input" type="password" name="password" autocomplete="new-password" required><span class="hint">At least 10 characters.</span></div>
    <div class="field"><label for="p2">Confirm password</label><input id="p2" class="input" type="password" name="confirm" autocomplete="new-password" required></div>
    ${['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) ? '' : html`<div class="field"><label for="st">Setup token</label><input id="st" class="input mono" type="password" name="setupToken" autocomplete="off"><span class="hint">You are not on the server machine: enter the TF_API_TOKEN from the server's environment.</span></div>`}
    <button class="btn primary" type="submit">Create admin and continue</button>`);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = formValues(form);
    if (v.password !== v.confirm) return fail('Passwords do not match.');
    try { await api('/auth/setup', { method: 'POST', body: v }); location.reload(); } catch (err) { fail(err.message); }
  });
}

// ── Shell ──────────────────────────────────────────────────
function shell() {
  render(root, html`<div class="app">
    <nav class="nav" aria-label="Primary"><div class="nav-brand"><div class="brand-mark">${icon('terminal')}</div><span class="h-sm grow">TestForge QA</span><span class="badge" data-version>v3</span></div>
      <div class="nav-project"></div><div class="nav-scroll"></div>
      <div class="nav-foot"></div></nav>
    <div class="main"><header class="topbar"><div class="crumbs grow"></div>
      <div class="row" data-top-actions></div>
      <button class="btn ghost icon-only" data-act="search" title="Go to… (Ctrl+K)" aria-label="Go to">${icon('search')}</button>
      <button class="btn ghost icon-only" data-act="bell" title="Notifications" aria-label="Notifications" style="position:relative">${icon('notifications')}<span class="badge numeric fail" data-bell hidden style="position:absolute;top:0;right:-2px;height:16px;font-size:10px"></span></button>
      <button class="btn ${chatOpen ? 'secondary' : ''}" data-act="chat" title="AI assistant (Ctrl+I)">${icon('forum', 'sm')} AI chat</button></header>
      <main class="content" id="page" tabindex="-1"></main></div>
    <aside class="chat" id="chat" ${chatOpen ? '' : 'hidden'}></aside></div>`);
  renderNav();
  renderUser();
  on(root, 'click', '[data-act]', (e, el) => {
    const a = el.dataset.act;
    if (a === 'chat') toggleChat();
    else if (a === 'search') quickSwitch();
    else if (a === 'bell') openNotifications();
    else if (a === 'project') projectMenu(el);
    else if (a === 'user') userMenu(el);
  });
  on(root, 'click', '.nav-group-title', (_e, el) => {
    const g = el.closest('.nav-group');
    g.classList.toggle('collapsed');
    const set = new Set(JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '[]'));
    g.classList.contains('collapsed') ? set.add(g.dataset.id) : set.delete(g.dataset.id);
    localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...set]));
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); quickSwitch(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'i') { e.preventDefault(); toggleChat(); }
  });
  if (chatOpen) mountChat();
  refreshBell();
}

const PLATFORM_ICON = { web: 'language', android: 'android', ios: 'phone_iphone' };
const platformLabel = (p) => p.platforms.map((x) => ({ web: 'Web', android: 'Android', ios: 'iOS' })[x]).join(' + ');

function renderNav() {
  const p = state.project;
  render($('.nav-project', root), p
    ? html`<button class="project-btn" data-act="project" aria-haspopup="menu">${icon(PLATFORM_ICON[p.platforms[0]] || 'folder', 'sm')}
        <span class="col grow" style="gap:0"><span class="label-sm muted">${platformLabel(p)} · ${p.tool[0].toUpperCase() + p.tool.slice(1)}</span><span class="label-lg truncate">${p.name}</span></span>${icon('unfold_more', 'sm muted')}</button>`
    : html`<a class="btn primary" style="width:100%" href="#/projects/new">${icon('add', 'sm')} Create project</a>`);
  navGroups = p ? buildNav(p, { permissions: state.permissions }, state.counts) : [];
  const collapsed = new Set(JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '[]'));
  const item = (it) => html`<a class="nav-item" href="#${it.path}" data-path="${it.path}">${icon(it.icon, 'sm')}<span class="truncate">${it.label}</span>${it.count != null ? html`<span class="badge numeric ${it.live ? 'running' : ''} count">${it.count}</span>` : ''}</a>`;
  render($('.nav-scroll', root), navGroups.map((g) => html`<div class="nav-group ${collapsed.has(g.id) ? 'collapsed' : ''}" data-id="${g.id}">
    <button class="nav-group-title" type="button" aria-expanded="${!collapsed.has(g.id)}">${icon('expand_more')}${g.title}</button>
    <div class="nav-items">${g.items.map((it) => (it.sub ? html`<div class="nav-subhead">${icon(it.icon, 'sm')}${it.label}</div><div class="nav-sub">${it.items.map(item)}</div>` : item(it)))}</div></div>`));
  markActive();
}
function markActive() {
  const path = currentPath();
  let best = null;
  for (const a of $$('.nav-item', root)) { a.removeAttribute('aria-current'); if (path === a.dataset.path || path.startsWith(a.dataset.path + '/')) { if (!best || a.dataset.path.length > best.dataset.path.length) best = a; } }
  if (best) { best.setAttribute('aria-current', 'page'); best.closest('.nav-group')?.classList.remove('collapsed'); }
}
function renderUser() {
  const u = state.user ?? { name: 'local', role: 'admin' };
  const roleLabel = { admin: 'Admin', qa: 'QA engineer', viewer: 'Viewer', runner: 'QA engineer' }[u.role] ?? u.role;
  render($('.nav-foot', root), html`<div class="avatar">${initials(u.name)}</div><div class="col grow" style="gap:0"><span class="label-lg truncate">${u.name}</span><span class="label-sm muted">${roleLabel}</span></div>
    <button class="btn ghost icon-only sm" data-act="user" aria-label="Account menu">${icon('more_vert', 'sm')}</button>`);
}

function projectMenu(anchor) {
  menu(anchor, [
    ...state.projects.map((p) => ({ label: p.name, icon: PLATFORM_ICON[p.platforms[0]], hint: platformLabel(p), onClick: () => setProject(p.id) })),
    '-',
    ...(can('admin') ? [{ label: 'New project', icon: 'add', onClick: () => (location.hash = '#/projects/new') }] : []),
    { label: 'All projects', icon: 'folder_open', onClick: () => (location.hash = '#/projects') },
  ]);
}
function userMenu(anchor) {
  menu(anchor, [
    ...(state.auth?.adminUrl && can('admin') ? [{ label: 'Admin console', icon: 'admin_panel_settings', href: state.auth.adminUrl }] : []),
    { label: 'Change password', icon: 'key', onClick: changePassword },
    { label: 'Design system', icon: 'palette', onClick: () => (location.hash = '#/styleguide') },
    '-',
    { label: 'Sign out', icon: 'logout', onClick: async () => { await api('/auth/logout', { method: 'POST' }).catch(() => {}); location.reload(); } },
  ]);
}
async function changePassword() {
  const { modal } = await import('./lib.js');
  await modal({ title: 'Change password', fields: [
    { name: 'current', label: 'Current password', type: 'password', required: true },
    { name: 'password', label: 'New password', type: 'password', required: true, hint: 'At least 10 characters.' },
  ], submitLabel: 'Update password', onSubmit: async (v) => { await api('/auth/password', { method: 'POST', body: v }); toast('Password updated', 'success'); } });
}

// ── Router ─────────────────────────────────────────────────
const currentPath = () => (location.hash.slice(1).split('?')[0] || '/dashboard');
export const navigate = (path) => { location.hash = '#' + path; };

async function route() {
  const path = currentPath();
  const query = Object.fromEntries(new URLSearchParams(location.hash.split('?')[1] || ''));
  if (query.project && query.project !== state.project?.id) setProject(query.project);
  const old = $('#page', root);
  if (!old) return;
  try { cleanup?.(); } catch { /* ignore */ }
  cleanup = null;
  // Drawers, dialogs and menus belong to the page that opened them.
  document.querySelectorAll('.drawer, .drawer-overlay, .overlay, .menu').forEach((el) => el.remove());
  // A fresh element per navigation: pages attach delegated listeners to their root, and those must not outlive the page.
  const page = old.cloneNode(false);
  old.replaceWith(page);
  page.className = 'content';
  markActive();
  const m = match(path);
  const crumbs = $('.crumbs', root);
  render($('[data-top-actions]', root), '');
  const meta = navIndex(navGroups).get(path);
  render(crumbs, html`<span>${state.project?.name ?? 'TestForge'}</span>${meta ? html`${icon('chevron_right', 'sm')}<span>${meta.group}</span>${meta.parent ? html`${icon('chevron_right', 'sm')}<span>${meta.parent}</span>` : ''}${icon('chevron_right', 'sm')}<b>${meta.label}</b>` : ''}`);
  if (!m) { render(page, empty('explore_off', 'Page not found', html`Nothing lives at <code>${path}</code>.`, html`<a class="btn" href="#/dashboard">Go to dashboard</a>`)); return; }
  if (!state.project && !['/projects/new', '/projects', '/styleguide'].includes(m.pattern)) { navigate('/projects/new'); return; }
  if (m.params.platform && m.params.platform !== 'web' && !state.project?.platforms.includes(m.params.platform)) { render(page, empty('block', 'Not part of this project', `This project does not target ${m.params.platform}. Switch project or add the platform in project settings.`)); return; }
  if (m.params.platform === 'web' && !state.project?.platforms.includes('web') && m.pattern.startsWith('/web')) { render(page, empty('block', 'Not a web project', 'This project targets mobile apps. Use the Mobile testing section.')); return; }
  render(page, loading());
  const token = Symbol();
  route.token = token;
  let mod;
  try { mod = await m.load(m.params); } catch (e) { console.error(e); mod = null; }
  if (route.token !== token) return;
  if (!mod?.default) { render(page, empty('construction', 'Not available', 'This page could not be loaded.')); return; }
  const ctx = {
    params: m.params, query, path, navigate,
    head: (title, sub = '', actions = '') => html`<div class="page-head"><div class="col grow" style="gap:2px"><h1 class="h-md">${title}</h1>${sub ? html`<span class="sub">${sub}</span>` : ''}</div>${actions}</div>`,
    fill: () => page.classList.add('fill'),
    actions: (tpl) => render($('[data-top-actions]', root), tpl),
  };
  page.innerHTML = '';
  try { cleanup = (await mod.default(page, ctx)) || null; }
  catch (e) { console.error(e); if (route.token === token) render(page, empty('error', 'Something went wrong', esc(e.message || String(e)), html`<button class="btn" onclick="location.reload()">Reload</button>`)); }
  page.focus({ preventScroll: true });
}

// ── Nav counts, notifications, quick switcher, chat ────────
async function refreshCounts() {
  if (!state.project) return;
  const c = await api(`/projects/${state.project.id}/nav-counts`).catch(() => null);
  if (!c) return;
  const changed = JSON.stringify(c) !== JSON.stringify(state.counts);
  state.counts = c;
  if (changed) renderNav();
}
async function refreshBell() {
  const n = await api('/notifications').catch(() => null);
  const b = $('[data-bell]', root);
  if (!n || !b) return;
  b.hidden = !n.unread;
  b.textContent = n.unread > 99 ? '99+' : String(n.unread);
}
async function openNotifications() {
  const { drawer, fmtAgo } = await import('./lib.js');
  const n = await api('/notifications').catch(() => ({ items: [] }));
  drawer({ title: 'Notifications', body: n.items.length ? html`<div class="list card">${n.items.map((x) => html`<div class="list-item" style="cursor:default;align-items:flex-start"><span class="dot ${x.read ? '' : 'info'}" style="margin-top:6px"></span><div class="col grow" style="gap:2px"><div class="row"><b class="label-lg grow">${x.title}</b><span class="muted mono-sm">${fmtAgo(x.at)}</span></div><div class="body-sm muted" style="white-space:pre-line">${x.body}</div>${x.link ? html`<a class="body-sm" href="${x.link}" data-open="${x.id}">Open</a>` : ''}</div></div>`)}</div>` : empty('notifications_off', 'No notifications'),
    foot: html`<a class="btn ghost" href="#/settings/notifications" data-settings>${icon('tune', 'sm')} Settings</a><span class="grow"></span>${n.unread ? html`<button class="btn" data-read>Mark all read</button>` : ''}`,
    onMount: (el, close) => {
      $('[data-read]', el)?.addEventListener('click', async () => { await api('/notifications/read', { method: 'POST', body: {} }); refreshBell(); close(); });
      el.addEventListener('click', (e) => {
        const a = e.target.closest('[data-open],[data-settings]');
        if (!a) return;
        if (a.dataset.open) api('/notifications/read', { method: 'POST', body: { ids: [a.dataset.open] } }).then(refreshBell).catch(() => {});
        close();
      });
    } });
}
function quickSwitch() {
  const items = navGroups.flatMap((g) => g.items.flatMap((i) => (i.sub ? i.items.map((s) => ({ ...s, label: `${i.label} › ${s.label}` })) : [i])));
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.style.placeItems = 'start center';
  ov.style.paddingTop = '12vh';
  render(ov, html`<div class="modal" style="width:min(560px,92vw)"><div class="input-icon" style="padding:12px">${icon('search')}<input class="input" placeholder="Go to page…" aria-label="Go to page" style="padding-left:32px"></div><div class="list scroll" style="max-height:50vh;border-top:1px solid var(--outline-variant)"></div></div>`);
  document.body.append(ov);
  const input = $('input', ov);
  const list = $('.list', ov);
  let sel = 0;
  let shown = items;
  const draw = () => { render(list, shown.map((it, i) => html`<div class="list-item ${i === sel ? 'selected' : ''}" data-i="${i}">${icon(it.icon, 'sm')}<span class="grow">${it.label}</span><span class="muted mono-sm">${it.path}</span></div>`)); };
  const go = (i) => { if (shown[i]) { navigate(shown[i].path); ov.remove(); } };
  input.addEventListener('input', () => { const q = input.value.toLowerCase(); shown = items.filter((i) => i.label.toLowerCase().includes(q) || i.path.includes(q)); sel = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { sel = Math.min(sel + 1, shown.length - 1); draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = Math.max(sel - 1, 0); draw(); e.preventDefault(); }
    else if (e.key === 'Enter') go(sel);
    else if (e.key === 'Escape') ov.remove();
  });
  list.addEventListener('click', (e) => { const r = e.target.closest('[data-i]'); if (r) go(+r.dataset.i); });
  ov.addEventListener('mousedown', (e) => { if (e.target === ov) ov.remove(); });
  draw();
  input.focus();
}
function toggleChat() {
  chatOpen = !chatOpen;
  localStorage.setItem('tf.chat', chatOpen ? '1' : '0');
  $('#chat', root).hidden = !chatOpen;
  $('[data-act=chat]', root).classList.toggle('secondary', chatOpen);
  if (chatOpen) mountChat();
}
let chatMounted = false;
async function mountChat() {
  if (chatMounted) return;
  chatMounted = true;
  try { (await import('./chat.js')).default($('#chat', root)); }
  catch (e) { console.error(e); render($('#chat', root), empty('forum', 'AI chat unavailable', e.message)); }
}

boot();
