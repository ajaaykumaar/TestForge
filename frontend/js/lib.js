// TestForge UI core: DOM + templating, HTTP, WebSocket, overlays, formatting. No framework, no build step.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ── Templating: html`` escapes every interpolation unless it is itself html`` / raw() ──
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Raw(String(s ?? ''));
const part = (v) => (v == null || v === false || v === true ? '' : v instanceof Raw ? v.s : Array.isArray(v) ? v.map(part).join('') : esc(v));
export function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => { out += s + (i < vals.length ? part(vals[i]) : ''); });
  return new Raw(out);
}
export const icon = (name, cls = '') => raw(`<span class="icon ${cls}" aria-hidden="true">${esc(name)}</span>`);
/** Replaces the children of `el` with the rendered template. */
export function render(el, tpl) { el.innerHTML = part(tpl); return el; }
/** Delegated events: on(root, 'click', '[data-act=save]', (e, el) => …). Returns an unsubscribe. */
export function on(root, type, sel, fn) {
  const h = (e) => { const el = e.target.closest?.(sel); if (el && root.contains(el)) fn(e, el); };
  root.addEventListener(type, h);
  return () => root.removeEventListener(type, h);
}
/** Collects named form values; checkboxes → boolean, multi-checkbox groups (name ending []) → array. */
export function formValues(root) {
  const out = {};
  for (const el of $$('[name]', root)) {
    const n = el.name;
    if (n.endsWith('[]')) { const k = n.slice(0, -2); out[k] ??= []; if (el.checked) out[k].push(el.value); continue; }
    if (el.type === 'checkbox') out[n] = el.checked;
    else if (el.type === 'radio') { if (el.checked) out[n] = el.value; else out[n] ??= undefined; }
    else if (el.type === 'number') out[n] = el.value === '' ? undefined : Number(el.value);
    else out[n] = el.value;
  }
  return out;
}

// ── HTTP ───────────────────────────────────────────────────
const unauthorizedHandlers = new Set();
export const onUnauthorized = (fn) => unauthorizedHandlers.add(fn);
export class ApiError extends Error { constructor(msg, status, data) { super(msg); this.status = status; this.data = data; } }

export async function api(path, { method = 'GET', body, form, signal, raw: wantRaw } = {}) {
  const headers = {};
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch('/api' + path, { method, headers, body: payload, signal, credentials: 'same-origin' });
  if (wantRaw && res.ok) return res;
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (res.status === 401 && !path.startsWith('/auth/')) unauthorizedHandlers.forEach((fn) => fn());
  if (!res.ok) throw new ApiError((data && data.error) || `Request failed (HTTP ${res.status})`, res.status, data);
  return data;
}
/** Downloads a server response as a file (export endpoints). */
export async function download(path, fallbackName = 'download') {
  const res = await fetch('/api' + path, { credentials: 'same-origin' });
  if (!res.ok) { const d = await res.json().catch(() => ({})); throw new ApiError(d.error || `HTTP ${res.status}`, res.status, d); }
  const name = /filename="?([^";]+)"?/.exec(res.headers.get('Content-Disposition') || '')?.[1] || fallbackName;
  saveBlob(await res.blob(), name);
}
export function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// ── Tiny event bus ─────────────────────────────────────────
const bus = new EventTarget();
export const emit = (type, detail) => bus.dispatchEvent(new CustomEvent(type, { detail }));
export function listen(type, fn) { const h = (e) => fn(e.detail); bus.addEventListener(type, h); return () => bus.removeEventListener(type, h); }

// ── WebSocket (auto-reconnect, re-subscribe) ───────────────
const wsListeners = new Set();
const subscriptions = new Set();
let socket;
function connect() {
  socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  socket.addEventListener('open', () => subscriptions.forEach((runId) => socket.send(JSON.stringify({ type: 'subscribe', runId }))));
  socket.addEventListener('message', (m) => { let msg; try { msg = JSON.parse(m.data); } catch { return; } wsListeners.forEach((fn) => fn(msg)); });
  socket.addEventListener('close', () => setTimeout(connect, 2000));
}
export function startSocket() { if (!socket) connect(); }
export function onSocket(fn) { wsListeners.add(fn); return () => wsListeners.delete(fn); }
export function subscribeRun(runId) {
  subscriptions.add(runId);
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'subscribe', runId }));
}

// ── Formatting ─────────────────────────────────────────────
export function fmtMs(ms) {
  if (ms == null || Number.isNaN(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}
export const fmtNum = (n) => (n == null ? '—' : Number(n).toLocaleString());
export const fmtPct = (n, d = 0) => (n == null || Number.isNaN(n) ? '—' : `${Number(n).toFixed(d)}%`);
export function fmtAgo(ts) {
  if (!ts) return '—';
  const t = typeof ts === 'string' ? Date.parse(ts) : ts;
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 30 * 86400) return `${Math.round(s / 86400)}d ago`;
  return new Date(t).toLocaleDateString();
}
export const fmtDate = (ts) => (ts ? new Date(ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
export const initials = (name = '') => name.split(/[\s._@-]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
export const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;

/** Status → badge class. Accepts run status, test status and TC review status. */
export function statusClass(s) {
  return ({
    passed: 'pass', pass: 'pass', approved: 'pass', done: 'pass', closed: 'pass', enabled: 'pass', connected: 'pass', valid: 'pass', online: 'pass',
    failed: 'fail', fail: 'fail', error: 'fail', invalid: 'fail', rejected: 'fail', blocked: 'fail', offline: 'fail', critical: 'fail', high: 'fail',
    flaky: 'flaky', warning: 'flaky', review: 'flaky', reviewed: 'info', medium: 'flaky', 'in-review': 'flaky', healing: 'flaky',
    running: 'running', queued: '', 'in-progress': 'running', open: 'running', draft: '', low: '',
  })[String(s || '').toLowerCase()] ?? '';
}
export const badge = (text, cls = statusClass(text)) => html`<span class="badge ${cls}">${String(text ?? '').toUpperCase()}</span>`;

export function runBadge(run) {
  const c = run.counts || {};
  switch (run.status) {
    case 'passed': return badge('PASS', 'pass');
    case 'flaky': return badge(`FLAKY ${c.flaky ?? ''}`, 'flaky');
    case 'failed': return badge(`FAIL ${c.failed ?? ''}`, 'fail');
    case 'running': return badge(`RUNNING ${(c.passed || 0) + (c.failed || 0) + (c.flaky || 0)}/${run.total || '…'}`, 'running');
    case 'queued': return badge('QUEUED', '');
    case 'aborted': return badge('ABORTED', '');
    default: return badge(run.status || '—', 'fail');
  }
}
/** Stacked pass/fail/flaky/skip bar. */
export function resultBar({ passed = 0, failed = 0, flaky = 0, skipped = 0 } = {}) {
  const t = passed + failed + flaky + skipped || 1;
  const seg = (n, c) => (n ? `<span class="${c}" style="width:${(n / t) * 100}%"></span>` : '');
  return raw(`<div class="bar" role="img" aria-label="${passed} passed, ${failed} failed, ${flaky} flaky, ${skipped} skipped">${seg(passed, 'p')}${seg(flaky, 's')}${seg(failed, 'f')}${seg(skipped, 'i')}</div>`);
}

// ── Toasts ─────────────────────────────────────────────────
const TOAST_ICON = { success: 'check_circle', error: 'error', warning: 'warning', info: 'info' };
export function toast(message, kind = 'info', ms = kind === 'error' ? 7000 : 3500) {
  let host = $('.toasts');
  if (!host) { host = document.createElement('div'); host.className = 'toasts'; host.setAttribute('role', 'status'); document.body.append(host); }
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  render(el, html`${icon(TOAST_ICON[kind] || 'info')}<div class="grow">${message}</div>`);
  host.append(el);
  setTimeout(() => el.remove(), ms);
}
/** Runs an async action with a busy button and error toast; returns the result or undefined. */
export async function busy(btn, fn, okMessage) {
  const prev = btn?.innerHTML;
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>' + prev; }
  try {
    const r = await fn();
    if (okMessage) toast(typeof okMessage === 'function' ? okMessage(r) : okMessage, 'success');
    return r;
  } catch (e) {
    toast(e.message || String(e), 'error');
    return undefined;
  } finally {
    if (btn && btn.isConnected) { btn.disabled = false; btn.innerHTML = prev; }
  }
}

// ── Modal ──────────────────────────────────────────────────
/**
 * Field-driven or free-form modal. Resolves with onSubmit's result (or the values), or null on cancel.
 * fields: [{ name, label, type: text|password|number|textarea|select|checkbox|switch|multi|file|hidden, options, value, required, hint, placeholder, mono, rows, full }]
 */
export function modal({ title, subtitle = '', fields = [], body, submitLabel = 'Save', cancelLabel = 'Cancel', danger = false, wide = false, onSubmit, onMount, hideSubmit = false }) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const grid = fields.length > 4 && wide;
    render(overlay, html`<form class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${title}" novalidate>
      <div class="modal-head"><div class="grow col gap-xs"><h2 class="h-md">${title}</h2>${subtitle ? html`<p class="muted body-sm" style="margin:0">${subtitle}</p>` : ''}</div>
        <button type="button" class="btn ghost icon-only" data-x aria-label="Close">${icon('close')}</button></div>
      <div class="modal-body">
        ${body ?? ''}
        <div class="${grid ? 'grid g2' : 'col gap-md'}">${fields.map(fieldTpl)}</div>
        <div class="callout error" data-err hidden>${icon('error')}<div class="grow" data-err-text></div></div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn ghost" data-x>${cancelLabel}</button>
        ${hideSubmit ? '' : html`<button type="submit" class="btn ${danger ? 'danger' : 'primary'}">${submitLabel}</button>`}
      </div></form>`);
    document.body.append(overlay);
    const form = $('form', overlay);
    const close = (v) => { overlay.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    document.addEventListener('keydown', onKey);
    $$('[data-x]', overlay).forEach((b) => b.addEventListener('click', () => close(null)));
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(null); });
    onMount?.(form, close);
    setTimeout(() => $('input:not([type=hidden]),select,textarea', form)?.focus(), 30);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = $('[data-err]', form);
      errBox.hidden = true;
      for (const f of fields) {
        const el = form.elements[f.name];
        if (f.required && el && !String(el.value ?? '').trim() && f.type !== 'file') { errBox.hidden = false; $('[data-err-text]', form).textContent = `${f.label} is required.`; el.focus(); return; }
      }
      const values = formValues(form);
      for (const f of fields.filter((x) => x.type === 'file')) values[f.name] = form.elements[f.name]?.files?.[0] ?? null;
      const btn = $('[type=submit]', form);
      if (!onSubmit) return close(values);
      btn.disabled = true;
      try { const r = await onSubmit(values, form); if (r !== false) close(r ?? values); }
      catch (err) { errBox.hidden = false; $('[data-err-text]', form).textContent = err.message || String(err); }
      finally { if (btn.isConnected) btn.disabled = false; }
    });
  });
}
export function fieldTpl(f) {
  const id = `f-${f.name}-${Math.random().toString(36).slice(2, 7)}`;
  const common = html`name="${f.name}" id="${id}" ${f.required ? raw('required') : ''} ${f.disabled ? raw('disabled') : ''} placeholder="${f.placeholder ?? ''}"`;
  let ctl;
  switch (f.type) {
    case 'hidden': return html`<input type="hidden" name="${f.name}" value="${f.value ?? ''}">`;
    case 'textarea': ctl = html`<textarea class="textarea ${f.mono ? 'mono' : ''}" rows="${f.rows ?? 4}" ${common}>${f.value ?? ''}</textarea>`; break;
    case 'select': ctl = html`<select class="select" ${common}>${(f.options || []).map((o) => { const [v, l] = Array.isArray(o) ? o : typeof o === 'object' ? [o.value, o.label] : [o, o]; return html`<option value="${v}" ${String(v) === String(f.value ?? '') ? raw('selected') : ''}>${l}</option>`; })}</select>`; break;
    case 'checkbox': return html`<label class="check" style="${f.full ? 'grid-column:1/-1' : ''}"><input type="checkbox" ${common} ${f.value ? raw('checked') : ''}> ${f.label}</label>`;
    case 'switch': return html`<label class="row" style="justify-content:space-between;${f.full ? 'grid-column:1/-1' : ''}"><span class="col gap-xs"><span class="label-lg">${f.label}</span>${f.hint ? html`<span class="muted body-sm">${f.hint}</span>` : ''}</span><span class="switch"><input type="checkbox" ${common} ${f.value ? raw('checked') : ''}><span></span></span></label>`;
    case 'multi': ctl = html`<div class="row wrap gap-md">${(f.options || []).map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return html`<label class="check"><input type="checkbox" name="${f.name}[]" value="${v}" ${(f.value || []).includes(v) ? raw('checked') : ''}> ${l}</label>`; })}</div>`; break;
    case 'file': ctl = html`<input type="file" class="input" style="padding-top:5px" ${common} accept="${f.accept ?? ''}">`; break;
    default: ctl = html`<input class="input ${f.mono ? 'mono' : ''}" type="${f.type || 'text'}" value="${f.value ?? ''}" ${common} ${f.type === 'number' && f.min != null ? raw(`min="${f.min}"`) : ''} autocomplete="${f.type === 'password' ? 'new-password' : 'off'}">`;
  }
  return html`<div class="field" style="${f.full ? 'grid-column:1/-1' : ''}"><label for="${id}">${f.label}${f.required ? ' *' : ''}</label>${ctl}${f.hint ? html`<span class="hint">${f.hint}</span>` : ''}</div>`;
}
export const confirmDialog = (title, message, { confirmLabel = 'Confirm', danger = true } = {}) =>
  modal({ title, body: html`<p class="body-sm" style="margin:0">${message}</p>`, submitLabel: confirmLabel, danger }).then((v) => v !== null);

// ── Drawer (detail panes instead of page navigation → less scrolling) ──
export function drawer({ title, subtitle = '', body, foot, wide = false, onMount, onClose }) {
  const ov = document.createElement('div');
  ov.className = 'drawer-overlay';
  const el = document.createElement('aside');
  el.className = `drawer ${wide ? 'wide' : ''}`;
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', title);
  render(el, html`<div class="drawer-head"><div class="grow col gap-xs" style="gap:0"><h2 class="h-sm truncate">${title}</h2>${subtitle ? html`<span class="muted mono-sm truncate">${subtitle}</span>` : ''}</div>
    <button class="btn ghost icon-only" data-close aria-label="Close">${icon('close')}</button></div>
    <div class="drawer-body">${body ?? ''}</div>${foot ? html`<div class="drawer-foot">${foot}</div>` : ''}`);
  document.body.append(ov, el);
  const close = () => { ov.remove(); el.remove(); document.removeEventListener('keydown', onKey); onClose?.(); };
  const onKey = (e) => { if (e.key === 'Escape' && !$('.overlay')) close(); };
  document.addEventListener('keydown', onKey);
  ov.addEventListener('click', close);
  $('[data-close]', el).addEventListener('click', close);
  onMount?.(el, close);
  return { el, close, body: $('.drawer-body', el) };
}

// ── Popup menu ─────────────────────────────────────────────
export function menu(anchor, items) {
  $('.menu')?.remove();
  const m = document.createElement('div');
  m.className = 'menu';
  m.setAttribute('role', 'menu');
  render(m, items.map((it, i) => (it === '-' ? html`<hr>` : it.href
    ? html`<a role="menuitem" href="${it.href}">${it.icon ? icon(it.icon, 'sm') : ''}${it.label}</a>`
    : html`<button role="menuitem" type="button" data-i="${i}" class="${it.danger ? 'err' : ''}">${it.icon ? icon(it.icon, 'sm') : ''}<span class="grow">${it.label}</span>${it.hint ? html`<span class="muted mono-sm">${it.hint}</span>` : ''}</button>`)));
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  const left = Math.min(r.left, innerWidth - m.offsetWidth - 8);
  const top = r.bottom + m.offsetHeight + 4 > innerHeight ? Math.max(8, r.top - m.offsetHeight - 4) : r.bottom + 4;
  Object.assign(m.style, { left: `${left}px`, top: `${top}px` });
  const close = () => { m.remove(); document.removeEventListener('mousedown', outside, true); };
  const outside = (e) => { if (!m.contains(e.target)) close(); };
  setTimeout(() => document.addEventListener('mousedown', outside, true));
  m.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) { close(); items[+b.dataset.i].onClick?.(); } else if (e.target.closest('a')) close(); });
}

export async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied to clipboard', 'success', 1500); return true; } catch { toast('Copy failed', 'error'); return false; }
}
export const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
export const empty = (iconName, title, text = '', action = '') => html`<div class="empty">${icon(iconName)}<div class="h-sm">${title}</div>${text ? html`<div class="body-sm" style="max-width:420px">${text}</div>` : ''}${action}</div>`;
export const loading = (text = 'Loading…') => html`<div class="empty"><span class="spinner"></span><div class="body-sm">${text}</div></div>`;

const CHECK_ICON = { ok: ['check_circle', 'ok'], warn: ['warning', 'warn'], fail: ['error', 'err'] };
/** The steps of a connection check (Settings › Test connection, Admin › Connection checks). */
export function checkResult(r) {
  if (!r) return '';
  return html`<div class="col" style="gap:6px" data-check-result>
    ${r.steps.map((s) => html`<div class="row gap-xs body-sm" style="align-items:flex-start">${icon(CHECK_ICON[s.level][0], `sm ${CHECK_ICON[s.level][1]}`)}<span class="grow" style="min-width:0;overflow-wrap:anywhere"><span class="label-lg">${s.label}</span>${s.detail ? html` <span class="muted">· ${s.detail}</span>` : ''}</span></div>`)}
    <span class="muted body-sm">Checked ${fmtAgo(r.at)}${r.by && r.by !== 'schedule' ? ` by ${r.by}` : r.by === 'schedule' ? ' (scheduled)' : ''} · ${r.ms} ms</span></div>`;
}
/** Badge for a check's overall level. */
export const checkBadge = (level) => badge(level === 'ok' ? 'passed' : level === 'warn' ? 'warnings' : 'failed', level === 'ok' ? 'pass' : level === 'warn' ? 'flaky' : 'fail');
