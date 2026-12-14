// TestForge bridge core: wires the unmodified Stitch screens to the control-plane API.
// Only existing design tokens/classes are used for anything rendered here.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const qs = (k) => new URLSearchParams(location.search).get(k);

/** First element matching `sel` whose trimmed text equals/starts with `text`. */
export function byText(sel, text, root = document, { starts = false } = {}) {
  return $$(sel, root).find((el) => {
    const t = el.textContent.trim();
    return starts ? t.startsWith(text) : t === text;
  });
}

// ── HTTP ────────────────────────────────────────────────────────────
export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch('/api' + path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (res.status === 401 && !path.startsWith('/auth/')) {
    // TF_API_TOKEN is set: sign in once, then reload so every panel re-hydrates.
    await signIn();
    location.reload();
    return new Promise(() => {}); // the page is reloading
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

// ── Session & role-based UI gating ──────────────────────────────────
// The server enforces permissions; this only keeps the UI honest (disables what the role can't do).
const ROLE_FOR = { run: 'runner', admin: 'admin' };
export const session = fetch('/api/auth/status').then((r) => r.json()).catch(() => ({ required: false, authenticated: true, user: { name: 'local', role: 'admin' }, permissions: ['view', 'run', 'admin'] }));
let perms = null;
session.then((s) => { perms = new Set(s.permissions ?? []); gateAll(); });

/** True/false once the session is known; true before that (the server still enforces). */
export const can = (perm) => !perms || perms.has(perm);

function gate(el) {
  const need = el.dataset.requires;
  if (!need || !perms || perms.has(need)) return;
  if (el.dataset.gated) return;
  el.dataset.gated = '1';
  el.setAttribute('aria-disabled', 'true');
  if ('disabled' in el && el.tagName !== 'A') el.disabled = true;
  el.classList.add('opacity-50', 'cursor-not-allowed');
  el.title = `Requires the ${ROLE_FOR[need] ?? need} role`;
}
function gateAll(root = document) {
  if (!perms) return;
  if (root.matches?.('[data-requires]')) gate(root);
  root.querySelectorAll?.('[data-requires]').forEach(gate);
}
// Re-apply to anything rendered later (tables, cards, modals).
new MutationObserver((muts) => muts.forEach((m) => m.addedNodes.forEach((n) => n.nodeType === 1 && gateAll(n))))
  .observe(document.documentElement, { childList: true, subtree: true });
// Links and buttons that stay clickable (e.g. <a>) are blocked here, before screen handlers run.
document.addEventListener('click', (e) => {
  const el = e.target.closest?.('[data-gated]');
  if (!el) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  toast(`Your role can't do this (${el.title.toLowerCase()}).`, 'error');
}, true);

/** Marks elements as needing a permission: requires(el, 'run' | 'admin'). */
export function requires(el, perm) {
  if (!el) return el;
  el.dataset.requires = perm;
  gate(el);
  return el;
}

let signingIn;
/** Shows a single access-token prompt (shared by every request that got 401). */
export function signIn() {
  signingIn ??= (async () => {
    for (;;) {
      const ok = await modal({
        title: 'Sign in to TestForge',
        subtitle: 'This control plane requires an access token (TF_API_TOKEN). Ask your administrator for it.',
        fields: [{ name: 'token', label: 'Access token', type: 'password', required: true }],
        submitLabel: 'Sign in',
        onSubmit: async (v) => { await api('/auth/login', { method: 'POST', body: { token: v.token } }); return true; },
      });
      if (ok) return;
    }
  })();
  return signingIn;
}

export async function signOut() {
  await api('/auth/logout', { method: 'POST' }).catch(() => {});
  location.reload();
}

// ── WebSocket (auto-reconnect, re-subscribe) ────────────────────────
const listeners = new Set();
const subscriptions = new Set();
let socket;
function connect() {
  socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  socket.addEventListener('open', () => subscriptions.forEach((runId) => socket.send(JSON.stringify({ type: 'subscribe', runId }))));
  socket.addEventListener('message', (m) => {
    let msg;
    try { msg = JSON.parse(m.data); } catch { return; }
    listeners.forEach((fn) => fn(msg));
  });
  socket.addEventListener('close', () => setTimeout(connect, 1500));
}
connect();
export function onMessage(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function subscribe(runId) {
  subscriptions.add(runId);
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'subscribe', runId }));
}

// ── Formatting ──────────────────────────────────────────────────────
export function fmtMs(ms) {
  if (ms == null || Number.isNaN(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}
export const fmtNum = (n) => (n == null ? '—' : Number(n).toLocaleString());
export function fmtAgo(ts) {
  if (!ts) return '';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

/** Badge classes straight from the design (status pills). */
export const BADGE = {
  pass: 'bg-success-container text-on-success-container',
  fail: 'bg-error-container text-on-error-container',
  flaky: 'bg-warning-container text-on-warning-container',
  info: 'bg-secondary-container text-on-secondary-container',
  idle: 'bg-surface-container-high text-on-surface-variant',
};

export function runBadge(run) {
  const c = run.counts || {};
  switch (run.status) {
    case 'passed': return { text: 'PASS', cls: BADGE.pass };
    case 'flaky': return { text: `FLAKY (${c.flaky})`, cls: BADGE.flaky };
    case 'failed': return { text: `FAIL (${c.failed})`, cls: BADGE.fail };
    case 'running': return { text: `RUNNING ${c.passed + c.failed + c.flaky}/${run.total || '…'}`, cls: BADGE.info };
    case 'queued': return { text: 'QUEUED', cls: BADGE.idle };
    case 'aborted': return { text: 'ABORTED', cls: BADGE.idle };
    default: return { text: String(run.status || '').toUpperCase(), cls: BADGE.fail };
  }
}

export const testDot = (t) =>
  t.state === 'running' || t.state === 'retrying' ? 'bg-secondary'
  : t.outcome === 'flaky' || t.classification === 'flaky' ? 'bg-warning'
  : t.status === 'skipped' ? 'bg-outline'
  : t.state === 'done' && t.status !== 'passed' ? 'bg-error'
  : t.state === 'done' ? 'bg-success' : 'bg-surface-container-highest';

// ── Shell hydration (header badges, nav rail) ──────────────────────
/** "viewer · pm  [Sign out]" next to the Playwright version (only when sign-in is required). */
async function renderUserChip(anchor) {
  const s = await session;
  if (!s.required || !s.user || $('#tf-user') || !anchor) return;
  const roleCls = { admin: BADGE.pass, runner: BADGE.info, viewer: BADGE.idle }[s.user.role] ?? BADGE.idle;
  const chip = document.createElement('span');
  chip.id = 'tf-user';
  chip.className = 'inline-flex items-center gap-gutter-sm font-mono text-mono-sm text-on-surface-variant';
  chip.innerHTML = `<span class="px-gutter-sm py-0.5 rounded-sm ${roleCls}" title="Signed-in role">${esc(s.user.role.toUpperCase())}</span>${esc(s.user.name)}
    <button type="button" class="font-label text-label-md text-secondary hover:underline">Sign out</button>`;
  $('button', chip).addEventListener('click', signOut);
  anchor.parentElement.append(chip);
}

/**
 * The Stitch sidebar ships a sample persona ("Maya Lin · Staff QA Engineer"). Show who is actually
 * signed in instead, so nobody mistakes the sample for the account doing the work.
 */
const ROLE_TITLES = { admin: 'Admin', runner: 'Runner (runs tests)', viewer: 'Viewer (read-only)' };
async function renderSidebarPersona() {
  const nameEl = $$('aside span').find((s) => s.textContent.trim() === 'Maya Lin' || s.dataset.tfPersona === 'name');
  if (!nameEl) return;
  const s = await session;
  const user = s.user ?? { name: 'local', role: 'admin' };
  const display = !s.required ? 'Local user' : user.name;
  const roleEl = nameEl.nextElementSibling;
  const avatar = nameEl.parentElement?.previousElementSibling;
  nameEl.dataset.tfPersona = 'name';
  nameEl.textContent = display;
  nameEl.title = display;
  if (roleEl) roleEl.textContent = !s.required ? 'Single-user mode · full access' : (ROLE_TITLES[user.role] ?? user.role);
  if (avatar) {
    const initials = display.split(/[\s._@-]+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('') || '?';
    avatar.textContent = initials;
    avatar.setAttribute('aria-hidden', 'true');
  }
}

/** Admin inbox bell (new devices, emulators, simulators, devices added by other admins). */
async function renderAdminBell(anchor) {
  const s = await session;
  if (!anchor || !(s.permissions ?? []).includes('admin')) return;
  let bell = $('#tf-bell');
  if (!bell) {
    bell = document.createElement('button');
    bell.id = 'tf-bell';
    bell.type = 'button';
    bell.className = 'relative w-8 h-8 rounded bg-surface-container-high border border-outline-variant text-on-surface-variant hover:text-on-surface flex items-center justify-center';
    bell.innerHTML = '<span class="material-symbols-outlined text-[18px]" aria-hidden="true">notifications</span><span data-count hidden class="absolute -top-1 -right-1 min-w-4 h-4 px-1 rounded-full bg-error text-on-error font-mono text-[10px] leading-4 text-center"></span>';
    bell.setAttribute('aria-label', 'Admin notifications');
    anchor.parentElement.append(bell);
    bell.addEventListener('click', openInbox);
    onMessage((msg) => { if (msg.channel === 'global' && msg.event.type === 'notification:new') refreshBell(); });
  }
  refreshBell();
}
async function refreshBell() {
  const bell = $('#tf-bell');
  if (!bell) return;
  const { unread } = await api('/notifications').catch(() => ({ unread: 0 }));
  const c = $('[data-count]', bell);
  c.hidden = !unread;
  c.textContent = unread > 99 ? '99+' : String(unread);
  bell.title = unread ? ` unread admin notification(s)` : 'Admin notifications';
}
async function openInbox() {
  const { items } = await api('/notifications');
  const rows = items.map((n) => `<li class="flex flex-col gap-gutter-xs p-gutter-sm rounded border ${n.read ? 'border-outline-variant bg-surface-container-low' : 'border-primary/50 bg-surface-container-high'}">
      <div class="flex items-center justify-between gap-gutter-sm"><span class="font-label text-label-lg text-on-surface">${esc(n.title)}</span><span class="font-mono text-mono-sm text-on-surface-variant shrink-0">${esc(fmtAgo(Date.parse(n.at)))}</span></div>
      <p class="font-body text-body-sm text-on-surface-variant whitespace-pre-line">${esc(n.body)}</p>
      ${n.link ? `<a class="font-label text-label-md text-secondary hover:underline" href="..${esc(n.link)}">Open</a>` : ''}
    </li>`).join('');
  const p = modal({ title: 'Admin notifications', subtitle: 'New device profiles, newly discovered emulators / simulators / cloud devices, and devices added by admins.', wide: true, submitLabel: 'Mark all read',
    extra: `<ol class="flex flex-col gap-gutter-sm max-h-[60vh] overflow-y-auto">${rows || '<li class="font-body text-body-sm text-on-surface-variant">Nothing yet.</li>'}</ol>` });
  if (await p) { await api('/notifications/read', { method: 'POST', body: {} }); refreshBell(); }
}

export async function hydrateShell() {
  renderSidebarPersona(); // needs only the session, not /meta
  try {
    const meta = await api('/meta');
    const pw = $$('header span').find((s) => /^Playwright /.test(s.textContent.trim()));
    if (pw) pw.textContent = `Playwright ${meta.playwrightVersion}`;
    const git = $$('header span').find((s) => / @ /.test(s.textContent.trim()) && s.textContent.trim().length < 40);
    if (git) git.textContent = `${meta.git.branch} @ ${meta.git.sha}`;
    const ws = $$('aside span').find((s) => s.previousElementSibling?.textContent.trim() === 'Workspace');
    if (ws) ws.textContent = meta.workspace;
    const live = $('a[href*="LiveExecutionTrace"] span.rounded-sm');
    if (live) { live.textContent = String(meta.runningRuns + meta.queuedRuns); live.hidden = meta.runningRuns + meta.queuedRuns === 0; }
    const workers = $$('aside span').find((s) => /Workers Online/.test(s.textContent));
    if (workers) workers.textContent = `${meta.busyWorkers}/${meta.maxWorkers} Workers Busy`;
    renderUserChip(pw);
    renderAdminBell(pw);
    return meta;
  } catch (e) {
    toast(`Control plane unreachable: ${e.message}`, 'error');
    return null;
  }
}

onMessage((msg) => {
  if (msg.channel === 'global' && msg.event.type === 'run:summary') {
    clearTimeout(hydrateShell._t);
    hydrateShell._t = setTimeout(hydrateShell, 400);
  }
});

// ── Toasts & modals (design tokens only) ────────────────────────────
export function toast(message, kind = 'info') {
  let host = $('#tf-toasts');
  if (!host) {
    host = document.createElement('div');
    host.id = 'tf-toasts';
    host.className = 'fixed bottom-gutter-xl right-gutter-xl z-50 flex flex-col gap-gutter-sm max-w-md';
    document.body.append(host);
  }
  const cls = kind === 'error' ? BADGE.fail + ' border-error/40' : kind === 'success' ? BADGE.pass + ' border-success/30' : 'bg-surface-container-high text-on-surface border-outline-variant';
  const el = document.createElement('div');
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  el.className = `px-gutter-md py-gutter-sm rounded border font-mono text-mono-sm whitespace-pre-wrap ${cls}`;
  el.textContent = message;
  host.append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 9000 : 4500);
}

/**
 * Promise-based form modal. fields: [{ name, label, type: text|password|textarea|select|checkbox|code, value, options, placeholder, hint, required }]
 * Resolves with values or null (cancelled). `onSubmit(values, ui)` may throw to keep the dialog open with an error.
 */
let modalSeq = 0;
export function modal({ title, subtitle = '', fields = [], submitLabel = 'Save', onSubmit, wide = false, extra = '' }) {
  // Per-instance ids: dialogs can stack (e.g. a confirmation over a results dialog), and shared ids would
  // make aria-labelledby and <label for> point at the first dialog.
  const uid = `tf-m${++modalSeq}`;
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-50 bg-surface/80 flex items-start justify-center overflow-y-auto p-gutter-xl';
    const input = 'w-full rounded bg-surface-container-low border border-outline-variant px-gutter-md py-gutter-sm font-mono text-mono-sm text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none';
    overlay.innerHTML = `
      <form role="dialog" aria-modal="true" aria-labelledby="${uid}-title" class="w-full ${wide ? 'max-w-4xl' : 'max-w-lg'} mt-section bg-surface-container border border-outline-variant rounded-md p-gutter-xl flex flex-col gap-gutter-lg">
        <header class="flex items-start justify-between gap-gutter-md border-b border-outline-variant pb-gutter-md">
          <div class="flex flex-col gap-gutter-xs">
            <h2 id="${uid}-title" class="font-headline text-headline-md text-on-surface">${esc(title)}</h2>
            ${subtitle ? `<p class="font-body text-body-sm text-on-surface-variant">${subtitle}</p>` : ''}
          </div>
          <button type="button" data-close aria-label="Close" class="w-8 h-8 rounded bg-surface-container-high border border-outline-variant text-on-surface-variant hover:text-on-surface flex items-center justify-center">
            <span class="material-symbols-outlined text-[18px]" aria-hidden="true">close</span>
          </button>
        </header>
        <div class="flex flex-col gap-gutter-md">
          ${fields.map((f) => {
            const id = `${uid}-f-${f.name}`;
            const hint = f.hint ? `<span class="font-body text-body-sm text-on-surface-variant">${f.hint}</span>` : '';
            if (f.type === 'checkbox') return `<label class="flex items-center gap-gutter-sm font-label text-label-lg text-on-surface"><input id="${id}" name="${f.name}" type="checkbox" ${f.value ? 'checked' : ''} class="rounded border-outline bg-surface-container text-primary focus:ring-primary">${esc(f.label)}</label>${hint}`;
            const ctl = f.type === 'textarea' || f.type === 'code'
              ? `<textarea id="${id}" name="${f.name}" rows="${f.rows ?? (f.type === 'code' ? 18 : 3)}" ${f.required ? 'required' : ''} placeholder="${esc(f.placeholder ?? '')}" class="${input} ${f.type === 'code' ? 'whitespace-pre' : ''}" spellcheck="false">${esc(f.value ?? '')}</textarea>`
              : f.type === 'select'
                ? `<select id="${id}" name="${f.name}" class="${input}">${(f.options ?? []).map((o) => `<option value="${esc(o.value)}" ${o.value === f.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`
                : `<input id="${id}" name="${f.name}" type="${f.type ?? 'text'}" value="${esc(f.value ?? '')}" ${f.required ? 'required' : ''} placeholder="${esc(f.placeholder ?? '')}" autocomplete="off" class="${input}">`;
            return `<label class="flex flex-col gap-gutter-xs" for="${id}"><span class="font-label text-label-md text-on-surface-variant">${esc(f.label)}</span>${ctl}${hint}</label>`;
          }).join('')}
          ${extra}
          <pre data-error hidden class="p-gutter-md rounded bg-error-container/30 border border-error/40 font-mono text-mono-sm text-on-error-container whitespace-pre-wrap"></pre>
        </div>
        <footer class="pt-gutter-md border-t border-outline-variant flex items-center justify-end gap-gutter-sm">
          <button type="button" data-close class="px-gutter-md py-gutter-sm rounded bg-surface-container-high border border-outline-variant text-on-surface font-label text-label-md hover:bg-surface-container-highest">Cancel</button>
          <button type="submit" class="px-gutter-lg py-gutter-sm rounded bg-primary text-on-primary font-label text-label-md hover:opacity-90">${esc(submitLabel)}</button>
        </footer>
      </form>`;
    document.body.append(overlay);
    const form = $('form', overlay);
    const errorEl = $('[data-error]', overlay);
    const submitBtn = $('button[type="submit"]', overlay);
    const close = (v) => { overlay.remove(); resolve(v); };
    $$('[data-close]', overlay).forEach((b) => b.addEventListener('click', () => close(null)));
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(null); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const values = {};
      for (const f of fields) {
        const el = form.elements[f.name];
        values[f.name] = f.type === 'checkbox' ? el.checked : el.value;
      }
      if (!onSubmit) return close(values);
      submitBtn.disabled = true;
      errorEl.hidden = true;
      try {
        const out = await onSubmit(values, { overlay, setError: (m) => { errorEl.textContent = m; errorEl.hidden = false; } });
        if (out !== false) close(out ?? values);
      } catch (err) {
        errorEl.textContent = err.message;
        errorEl.hidden = false;
      } finally {
        submitBtn.disabled = false;
      }
    });
    setTimeout(() => form.querySelector('input,textarea,select')?.focus(), 0);
  });
}

export function setBadge(el, text, cls) {
  if (!el) return;
  el.textContent = text;
  for (const c of Object.values(BADGE).join(' ').split(' ')) el.classList.remove(c);
  cls.split(' ').forEach((c) => el.classList.add(c));
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

export const traceViewerUrl = (zipUrl) => `/trace-viewer/index.html?trace=${encodeURIComponent(location.origin + zipUrl)}`;
