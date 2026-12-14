// AI chat panel: talks to the project-aware assistant with any ready provider. Replies may carry suggested
// actions (open a page, run cases, generate, heal, log a bug); nothing runs until the user clicks it.
import { $, api, html, icon, render, toast, listen, confirmDialog, empty } from './lib.js';
import { state, pp, can } from './state.js';
import { wfBase } from './components/workflow.js';
import { openDefectDialog } from './components/defect-dialog.js';

const KEY = () => `tf.chat.${state.project?.id ?? '_'}`;
const load = () => { try { return JSON.parse(localStorage.getItem(KEY()) || '[]'); } catch { return []; } };
const save = (log) => localStorage.setItem(KEY(), JSON.stringify(log.slice(-60)));
const ACTION_ICON = { navigate: 'arrow_forward', run: 'play_arrow', generate: 'auto_awesome', heal: 'healing', 'log-bug': 'bug_report' };
const SUGGESTIONS = ['What failed in the latest run and why?', 'Which stories have no test cases yet?', 'Suggest smoke tests for checkout', 'Summarise open defects by severity'];

export default async function mountChat(el) {
  let providers = [];
  let log = load();
  let sending = false;

  render(el, html`<div class="row gap-sm" style="padding:10px 12px;border-bottom:1px solid var(--outline-variant)">${icon('forum', 'sm')}<span class="h-sm grow">AI assistant</span>
      <select class="select" data-provider style="width:150px;height:28px" aria-label="AI provider"></select>
      <button class="btn ghost icon-only sm" data-clear title="Clear conversation" aria-label="Clear conversation">${icon('delete_sweep', 'sm')}</button></div>
    <div class="chat-log" data-log aria-live="polite"></div>
    <form class="col gap-xs" data-form style="padding:10px 12px;border-top:1px solid var(--outline-variant)">
      <textarea class="textarea" rows="3" data-input placeholder="Ask about runs, cases, defects… (Enter to send, Shift+Enter for a new line)" aria-label="Message"></textarea>
      <div class="row gap-sm"><span class="muted label-sm grow" data-meta></span><button class="btn primary sm" type="submit" data-send>${icon('send', 'sm')} Send</button></div></form>`);
  const logEl = $('[data-log]', el);
  const sel = $('[data-provider]', el);
  const input = $('[data-input]', el);

  const loadProviders = async () => {
    providers = (await api('/ai/providers').catch(() => [])).filter((p) => p.ready);
    const pref = localStorage.getItem('tf.chat.provider');
    render(sel, providers.length ? providers.map((p) => html`<option value="${p.id}" ${(pref ? p.id === pref : p.isDefault) ? 'selected' : ''}>${p.name.replace(/ \(.*\)$/, '')}</option>`) : html`<option value="">No provider ready</option>`);
  };

  const draw = () => {
    if (!log.length) {
      render(logEl, html`${empty('forum', 'Ask about this project', providers.length ? 'The assistant sees live runs, cases, defects and stories. It suggests actions; you decide.' : html`No AI provider is ready. ${can('admin') ? html`Add a key under <a href="#/settings/ai">Settings › AI accounts</a>.` : 'Ask an admin to add one.'}`)}
        ${providers.length ? html`<div class="col gap-xs">${SUGGESTIONS.map((s) => html`<button class="btn sm ghost" style="justify-content:flex-start;white-space:normal;text-align:left" data-suggest="${s}">${icon('lightbulb', 'sm muted')}${s}</button>`)}</div>` : ''}`);
      return;
    }
    render(logEl, log.map((m, i) => m.role === 'user' ? html`<div class="msg user">${m.content}</div>`
      : m.role === 'error' ? html`<div class="msg tool">${icon('error', 'sm err')} ${m.content}</div>`
      : html`<div class="col gap-xs"><div class="msg assistant">${m.content}</div>
        ${(m.actions ?? []).length ? html`<div class="row wrap gap-xs">${m.actions.map((a, j) => html`<button class="btn sm ${a.done ? 'ghost' : ''}" data-action="${i}:${j}" ${a.done ? 'disabled' : ''}>${icon(a.done ? 'check' : ACTION_ICON[a.type] ?? 'bolt', 'sm')}${a.label || describe(a)}</button>`)}</div>` : ''}
        ${m.model ? html`<span class="muted label-sm">${m.providerName ?? ''} · ${m.model}</span>` : ''}</div>`));
    if (sending) logEl.insertAdjacentHTML('beforeend', '<div class="msg tool"><span class="spinner"></span> Thinking…</div>');
    logEl.scrollTop = logEl.scrollHeight;
  };

  const send = async (text) => {
    text = text.trim();
    if (!text || sending) return;
    if (!state.project) return toast('Pick a project first.', 'warning');
    log.push({ role: 'user', content: text });
    sending = true; input.value = ''; draw();
    try {
      const messages = log.filter((m) => m.role === 'user' || m.role === 'assistant').map((m) => ({ role: m.role, content: m.content }));
      const r = await api(pp('/assistant'), { method: 'POST', body: { messages, provider: sel.value || undefined, page: location.hash.slice(1) } });
      log.push({ role: 'assistant', content: r.text || '(no answer)', actions: r.actions ?? [], model: r.model, providerName: r.providerName });
      $('[data-meta]', el).textContent = r.usage ? `${r.usage.input ?? r.usage.inputTokens ?? '?'} in · ${r.usage.output ?? r.usage.outputTokens ?? '?'} out tokens` : '';
    } catch (e) { log.push({ role: 'error', content: e.message }); }
    finally { sending = false; save(log); draw(); }
  };

  const runAction = async (a) => {
    const platform = state.project.platforms[0];
    switch (a.type) {
      case 'navigate': location.hash = a.path; return true;
      case 'generate': location.hash = `${wfBase(platform)}/generate?mode=area&text=${encodeURIComponent(a.text)}`; return true;
      case 'run': {
        if (!can('run')) return toast('Your role cannot start runs.', 'warning'), false;
        if (platform !== 'web') { location.hash = `${wfBase(platform)}/execute`; toast('Pick the app build and devices, then start the run.', 'info'); return true; }
        const scope = a.tcIds?.length ? `${a.tcIds.length} case(s): ${a.tcIds.slice(0, 6).join(', ')}${a.tcIds.length > 6 ? '…' : ''}` : a.types?.length ? `types ${a.types.join(', ')}` : 'all approved cases';
        if (!(await confirmDialog('Start a run?', `Runs ${scope} against the project's base URL in Chromium.`, { confirmLabel: 'Run', danger: false }))) return false;
        const r = await api(pp('/runs'), { method: 'POST', body: { tcIds: a.tcIds ?? [], types: a.types ?? [], approvedOnly: !a.tcIds?.length } });
        location.hash = `/runs/${r.id}`; return true;
      }
      case 'heal': {
        if (!can('run')) return toast('Your role cannot heal tests.', 'warning'), false;
        const r = await api(pp('/healing/analyse'), { method: 'POST', body: { runId: a.runId, testId: a.testId } });
        location.hash = `/healing?id=${r.id}`; return true;
      }
      case 'log-bug': await openDefectDialog({ runId: a.runId, testId: a.testId }); return true;
      default: return false;
    }
  };

  logEl.addEventListener('click', async (e) => {
    const s = e.target.closest('[data-suggest]');
    if (s) return send(s.dataset.suggest);
    const b = e.target.closest('[data-action]');
    if (!b) return;
    const [i, j] = b.dataset.action.split(':').map(Number);
    const a = log[i]?.actions?.[j];
    if (!a) return;
    b.disabled = true;
    try { if (await runAction(a)) { a.done = true; save(log); } } catch (err) { toast(err.message, 'error'); }
    draw();
  });
  $('[data-form]', el).addEventListener('submit', (e) => { e.preventDefault(); send(input.value); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input.value); } });
  sel.addEventListener('change', () => localStorage.setItem('tf.chat.provider', sel.value));
  $('[data-clear]', el).addEventListener('click', () => { log = []; save(log); draw(); });
  listen('project', () => { log = load(); draw(); });

  await loadProviders();
  draw();
}

function describe(a) {
  if (a.type === 'navigate') return `Open ${a.path}`;
  if (a.type === 'run') return a.tcIds?.length ? `Run ${a.tcIds.length} case(s)` : `Run ${a.types?.join(', ') || 'cases'}`;
  if (a.type === 'generate') return 'Generate test cases';
  if (a.type === 'heal') return 'Analyse & heal';
  return 'Log bug';
}
