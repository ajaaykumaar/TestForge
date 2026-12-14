/**
 * QA Agents panel (Test Matrix & Runner screen). An agent is a saved bundle of preselected checks
 * (suites, browsers, pipeline checks, quality gates, optional test-case scope) that runs a full QA
 * pass on demand or on its own schedule. Built from the screen's existing card/badge/button styles.
 */
import { $, $$, api, BADGE, can, esc, fmtAgo, fmtMs, modal, onMessage, toast } from './core.js';

const SUITE_LABEL = { smoke: 'Smoke', sanity: 'Sanity', e2e: 'E2E', regression: 'Regression', api: 'API', visual: 'Visual', a11y: 'WCAG', perf: 'Vitals', integration: 'Integration', health: 'Health', crossbrowser: 'Cross-Browser', security: 'Security' };
const STEP_CLS = { passed: 'bg-success', failed: 'bg-error', running: 'bg-secondary animate-pulse', pending: 'bg-surface-container-highest', skipped: 'bg-outline' };
const EXEC_BADGE = { passed: ['PASS', BADGE.pass], failed: ['FAIL', BADGE.fail], running: ['RUNNING', BADGE.info], error: ['ERROR', BADGE.fail], aborted: ['ABORTED', BADGE.idle] };
const BTN = 'inline-flex items-center gap-gutter-xs px-gutter-md py-1 rounded bg-surface-container-high border border-outline-variant text-on-surface font-label text-label-md hover:bg-surface-container-highest transition-colors duration-state-change';
const INPUT = 'w-full rounded bg-surface-container-low border border-outline-variant px-gutter-md py-gutter-sm font-mono text-mono-sm text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none';
const CB = 'rounded border-outline bg-surface-container text-primary focus:ring-primary';

let cat = null;
let envs = [];
let list = [];
let host;

const icon = (name) => `<span class="material-symbols-outlined text-[18px]" aria-hidden="true">${name}</span>`;
const badge = (text, cls) => `<span class="px-gutter-sm py-0.5 rounded-sm font-mono text-mono-sm ${cls}">${esc(text)}</span>`;

function scheduleText(a) {
  if (!a.schedule?.enabled) return 'On demand';
  const next = a.nextRunAt ? ` · next ${new Date(a.nextRunAt).toLocaleString()}` : '';
  return `${a.schedule.cron} ${a.schedule.timezone}${next}`;
}

function stepsHtml(exec) {
  if (!exec?.steps) return '';
  return `<ol class="flex flex-wrap items-center gap-gutter-sm" aria-label="Pipeline steps">${exec.steps.map((s) => `
    <li class="inline-flex items-center gap-gutter-xs px-gutter-sm py-0.5 rounded-sm bg-surface-container-low border border-outline-variant font-mono text-mono-sm text-on-surface" title="${esc(s.detail ?? s.status)}">
      <span class="w-2 h-2 rounded-full ${STEP_CLS[s.status] ?? STEP_CLS.pending}" aria-hidden="true"></span>${esc(s.label)}
      <span class="sr-only">${esc(s.status)}</span>
      ${s.runId ? `<a class="text-secondary hover:underline" href="../live-execution-trace/LiveExecutionTrace.html?run=${encodeURIComponent(s.runId)}">${esc(s.runId)}</a>` : ''}
    </li>`).join('')}</ol>`;
}

function rowHtml(a) {
  const last = a.lastExecution;
  const [bt, bc] = last ? EXEC_BADGE[last.status] ?? ['—', BADGE.idle] : ['NEVER RUN', BADGE.idle];
  const checks = [...a.suites.map((s) => SUITE_LABEL[s] ?? s), ...(a.scope?.files?.length ? [`${a.scope.files.length} test file(s)`] : []), ...(a.scope?.grep ? [a.scope.grep] : [])];
  const env = envs.find((e) => e.id === a.envId)?.name ?? a.envId;
  return `
  <article data-agent="${esc(a.id)}" class="bg-surface-container-low border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-sm">
    <div class="flex flex-wrap items-start justify-between gap-gutter-md">
      <div class="flex flex-col gap-gutter-xs min-w-0">
        <div class="flex flex-wrap items-center gap-gutter-sm">
          <h3 class="font-headline text-headline-sm text-on-surface">${esc(a.name)}</h3>
          ${badge(a.running ? 'RUNNING' : bt, a.running ? BADGE.info : bc)}
          ${a.enabled ? '' : badge('DISABLED', BADGE.idle)}
        </div>
        ${a.description ? `<p class="font-body text-body-sm text-on-surface-variant">${esc(a.description)}</p>` : ''}
        <p class="font-mono text-mono-sm text-on-surface-variant">${esc(env)} · ${esc(checks.join(', '))} · ${esc(a.browsers.join(', ') || 'API only')}</p>
        <p class="font-mono text-mono-sm text-on-surface-variant">${icon('schedule')} ${esc(scheduleText(a))}${last ? ` · last ${esc(fmtAgo(last.startedAt))} by ${esc(last.actor)}${last.verdict ? ` · ${esc(last.verdict)}` : ''}` : ''}</p>
      </div>
      <div class="flex flex-wrap items-center gap-gutter-sm">
        ${a.running
          ? `<button type="button" data-act="abort" data-requires="run" class="${BTN}">${icon('stop_circle')}Abort</button>`
          : `<button type="button" data-act="run" data-requires="run" class="inline-flex items-center gap-gutter-xs px-gutter-md py-1 rounded bg-primary text-on-primary font-label text-label-md hover:opacity-90">${icon('play_circle')}Run now</button>`}
        <button type="button" data-act="schedule" data-requires="run" class="${BTN}">${icon('event_repeat')}${a.schedule?.enabled ? 'Pause schedule' : 'Schedule'}</button>
        <button type="button" data-act="edit" data-requires="run" class="${BTN}">${icon('tune')}Edit</button>
        <button type="button" data-act="history" class="${BTN}">${icon('history')}History</button>
        <button type="button" data-act="delete" data-requires="run" class="${BTN}" aria-label="Delete ${esc(a.name)}">${icon('delete')}</button>
      </div>
    </div>
    <div data-steps></div>
  </article>`;
}

async function refresh() {
  try {
    list = await api('/agents');
  } catch (e) {
    host.querySelector('[data-list]').innerHTML = `<p class="font-mono text-mono-sm text-on-error-container">${esc(e.message)}</p>`;
    return;
  }
  const box = host.querySelector('[data-list]');
  box.innerHTML = list.length
    ? list.map(rowHtml).join('')
    : `<p class="font-body text-body-sm text-on-surface-variant">No agents yet. Start from a template above, or set up the matrix and choose <b>Save as QA Agent</b>.</p>`;
  host.querySelector('[data-count]').textContent = `${list.length} agent${list.length === 1 ? '' : 's'} · ${list.filter((a) => a.schedule?.enabled && a.enabled).length} scheduled`;
  // Steps of the latest execution per agent.
  const execs = await api('/agents/executions?limit=100').catch(() => []);
  for (const a of list) {
    const e = execs.find((x) => x.agentId === a.id);
    const slot = box.querySelector(`[data-agent="${a.id}"] [data-steps]`);
    if (slot && e) slot.innerHTML = stepsHtml(e);
  }
}

function groupHtml(name, items, selected) {
  return `<div class="flex flex-wrap gap-gutter-sm">${items.map((it) => `
    <label class="inline-flex items-center gap-gutter-xs px-gutter-sm py-1 rounded bg-surface-container-low border border-outline-variant font-label text-label-md text-on-surface" ${it.title ? `title="${esc(it.title)}"` : ''}>
      <input type="checkbox" data-group="${name}" value="${esc(it.id)}" ${selected.includes(it.id) ? 'checked' : ''} class="${CB}">${esc(it.label)}
    </label>`).join('')}</div>`;
}

const section = (title, body, hint = '') => `<fieldset class="flex flex-col gap-gutter-xs"><legend class="font-label text-label-md text-on-surface-variant mb-gutter-xs">${esc(title)}</legend>${body}${hint ? `<span class="font-body text-body-sm text-on-surface-variant">${hint}</span>` : ''}</fieldset>`;
const num = (name, label, value, min, max) => `<label class="flex flex-col gap-gutter-xs"><span class="font-label text-label-md text-on-surface-variant">${esc(label)}</span><input data-num="${name}" type="number" min="${min}" max="${max}" value="${esc(value)}" class="${INPUT}"></label>`;

/** Create or edit an agent. `seed` is a template, the runner selection, or an existing agent. */
async function editAgent(seed = {}, existing = null) {
  cat ??= await api('/agents/catalogue');
  const v = {
    name: '', description: '', envId: envs[0]?.id ?? 'local', enabled: true, suites: [], browsers: ['chromium'], checks: ['preflight', 'triage', 'gates'],
    gates: { minPassRate: 100, maxFailures: 0, maxFlaky: 3, maxDurationMin: 0 }, workers: 4, retries: 1, scope: {}, schedule: { enabled: false, cron: '0 2 * * *', timezone: 'UTC' },
    ...seed,
  };
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const extra = [
    section('Suites (preselected checks)', groupHtml('suites', cat.suites.map((s) => ({ id: s, label: SUITE_LABEL[s] ?? s })), v.suites)),
    section('Browsers & viewports', groupHtml('browsers', cat.browsers.map((b) => ({ id: b, label: b })), v.browsers), 'API-only agents need no browser.'),
    section('QA pipeline', groupHtml('checks', cat.checks.map((c) => ({ id: c.id, label: c.label, title: c.description })), v.checks),
      'Preflight probes the app · Fresh auth re-creates sessions · Triage re-runs failures once to separate flaky from real · Quality gates decide the verdict · Notify posts to Slack.'),
    section('Quality gates', `<div class="grid grid-cols-2 sm:grid-cols-4 gap-gutter-sm">
      ${num('minPassRate', 'Min pass rate %', v.gates.minPassRate, 0, 100)}${num('maxFailures', 'Max failures', v.gates.maxFailures, 0, 100000)}
      ${num('maxFlaky', 'Max flaky', v.gates.maxFlaky, 0, 100000)}${num('maxDurationMin', 'Max minutes (0 = none)', v.gates.maxDurationMin, 0, 1440)}</div>`),
    section('Test-case scope (optional)', `<div class="grid grid-cols-1 gap-gutter-sm">
      <input data-scope="grep" placeholder="Tag filter, e.g. @story-CHK-101 or @sprint-24" value="${esc(v.scope?.grep ?? '')}" class="${INPUT}">
      <textarea data-scope="files" rows="3" placeholder="tests/e2e/checkout.spec.ts&#10;tests/smoke/home.spec.ts:12" class="${INPUT}" spellcheck="false">${esc((v.scope?.files ?? []).join('\n'))}</textarea></div>`,
      'Limit the agent to specific test cases: one spec file (optionally :line) per line and/or a tag filter. Combined with the suites above.'),
    section('Execution', `<div class="grid grid-cols-2 gap-gutter-sm">${num('workers', 'Parallel workers', v.workers, 1, 8)}${num('retries', 'Retries on failure', v.retries, 0, 5)}</div>`),
    section('Schedule', `<div class="flex flex-col gap-gutter-sm">
      <label class="flex items-center gap-gutter-sm font-label text-label-lg text-on-surface"><input data-sched="enabled" type="checkbox" ${v.schedule.enabled ? 'checked' : ''} class="${CB}">Run on a schedule</label>
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-gutter-sm">
        <select data-sched="preset" class="${INPUT}" aria-label="Common schedules">
          <option value="">Common schedules…</option>
          <option value="*/30 * * * *">Every 30 minutes</option><option value="0 * * * *">Hourly</option>
          <option value="0 2 * * *">Daily 02:00</option><option value="0 9 * * 1-5">Weekdays 09:00</option><option value="0 6 * * 1">Mondays 06:00</option>
        </select>
        <input data-sched="cron" value="${esc(v.schedule.cron)}" placeholder="cron: m h dom mon dow" aria-label="Cron expression" class="${INPUT}">
        <input data-sched="timezone" value="${esc(v.schedule.timezone || tz)}" placeholder="${esc(tz)}" aria-label="Time zone" class="${INPUT}">
      </div></div>`, `Standard 5-field cron in the given IANA time zone (yours: ${esc(tz)}). At most every 5 minutes; a tick is skipped while the previous execution is still running.`),
  ].join('');

  return modal({
    title: existing ? `Edit agent · ${existing.name}` : 'New QA agent',
    subtitle: 'Preselect the checks this agent runs. It executes them in order and gives a pass/fail verdict.',
    wide: true,
    submitLabel: existing ? 'Save agent' : 'Create agent',
    fields: [
      { name: 'name', label: 'Name', value: v.name, required: true, placeholder: 'Checkout release gate' },
      { name: 'description', label: 'Description', value: v.description, placeholder: 'What this agent guards' },
      { name: 'envId', label: 'Environment', type: 'select', value: v.envId, options: envs.map((e) => ({ value: e.id, label: `${e.name}${e.readOnly ? ' (read-only)' : ''}` })) },
      { name: 'enabled', label: 'Enabled', type: 'checkbox', value: v.enabled },
    ],
    extra,
    onSubmit: async (vals, { overlay }) => {
      const group = (g) => $$(`[data-group="${g}"]`, overlay).filter((c) => c.checked).map((c) => c.value);
      const n = (k) => Number($(`[data-num="${k}"]`, overlay).value);
      const body = {
        ...vals,
        suites: group('suites'), browsers: group('browsers'), checks: group('checks'),
        gates: { minPassRate: n('minPassRate'), maxFailures: n('maxFailures'), maxFlaky: n('maxFlaky'), maxDurationMin: n('maxDurationMin') },
        workers: n('workers'), retries: n('retries'),
        scope: { grep: $('[data-scope="grep"]', overlay).value.trim(), files: $('[data-scope="files"]', overlay).value.split(/\n+/).map((s) => s.trim()).filter(Boolean) },
        schedule: { enabled: $('[data-sched="enabled"]', overlay).checked, cron: $('[data-sched="cron"]', overlay).value.trim(), timezone: $('[data-sched="timezone"]', overlay).value.trim() || 'UTC' },
        ...(seed.template ? { template: seed.template } : {}),
      };
      const saved = existing
        ? await api(`/agents/${existing.id}`, { method: 'PATCH', body })
        : await api('/agents', { method: 'POST', body });
      toast(`${existing ? 'Saved' : 'Created'} agent "${saved.name}"${saved.nextRunAt ? ` · next run ${new Date(saved.nextRunAt).toLocaleString()}` : ''}`, 'success');
      await refresh();
      return saved;
    },
  });
}

// Wire the common-schedule dropdown inside the modal (delegated; the modal is created on demand).
document.addEventListener('change', (e) => {
  if (e.target.matches?.('[data-sched="preset"]') && e.target.value) {
    const form = e.target.closest('form');
    $('[data-sched="cron"]', form).value = e.target.value;
    $('[data-sched="enabled"]', form).checked = true;
  }
});

async function history(a) {
  const execs = await api(`/agents/executions?agent=${encodeURIComponent(a.id)}&limit=25`);
  const rows = execs.map((e) => {
    const [t, c] = EXEC_BADGE[e.status] ?? ['—', BADGE.idle];
    const dur = e.finishedAt ? fmtMs(e.finishedAt - e.startedAt) : '…';
    return `<li class="flex flex-col gap-gutter-xs border-b border-outline-variant pb-gutter-sm">
      <div class="flex flex-wrap items-center gap-gutter-sm font-mono text-mono-sm text-on-surface">${badge(t, c)} ${esc(new Date(e.startedAt).toLocaleString())} · ${esc(dur)} · ${esc(e.trigger)} · ${esc(e.actor)}
        ${e.runId ? `<a class="text-secondary hover:underline" href="../reports-coverage/ReportsCoverage.html?run=${encodeURIComponent(e.runId)}">report</a>` : ''}</div>
      ${e.verdict ? `<p class="font-body text-body-sm text-on-surface-variant">${esc(e.verdict)}</p>` : ''}
      ${stepsHtml(e)}
      <ul class="font-mono text-mono-sm text-on-surface-variant">${e.steps.filter((s) => s.detail).map((s) => `<li>${esc(s.label)}: ${esc(s.detail)}</li>`).join('')}</ul>
    </li>`;
  }).join('');
  await modal({ title: `History · ${a.name}`, wide: true, submitLabel: 'Close', extra: `<ol class="flex flex-col gap-gutter-sm">${rows || '<li class="font-body text-body-sm text-on-surface-variant">No executions yet.</li>'}</ol>` });
}

async function onAction(e) {
  const btn = e.target.closest('button[data-act]');
  if (!btn || btn.dataset.gated) return;
  const a = list.find((x) => x.id === btn.closest('[data-agent]')?.dataset.agent);
  if (!a) return;
  try {
    switch (btn.dataset.act) {
      case 'run': {
        btn.disabled = true;
        const ex = await api(`/agents/${a.id}/run`, { method: 'POST' });
        toast(`Agent "${a.name}" started (${ex.id})`, 'success');
        break;
      }
      case 'abort': await api(`/agents/${a.id}/abort`, { method: 'POST' }); toast(`Aborting "${a.name}"…`); break;
      case 'edit': await editAgent(a, a); break;
      case 'history': await history(a); break;
      case 'schedule': {
        if (a.schedule?.enabled) {
          await api(`/agents/${a.id}`, { method: 'PATCH', body: { schedule: { ...a.schedule, enabled: false } } });
          toast(`Schedule paused for "${a.name}"`);
        } else {
          await editAgent({ ...a, schedule: { ...a.schedule, enabled: true } }, a);
        }
        break;
      }
      case 'delete': {
        const ok = await modal({ title: `Delete agent "${a.name}"?`, subtitle: 'Its schedule stops. Past runs and reports are kept.', submitLabel: 'Delete agent' });
        if (!ok) return;
        await api(`/agents/${a.id}`, { method: 'DELETE' });
        toast(`Deleted "${a.name}"`);
        break;
      }
    }
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
    refresh();
  }
}

/**
 * Mounts the panel after `anchor` (the run controls section) and adds "Save as QA Agent" next to the
 * run button. `selection()` returns the runner's current matrix.
 */
export async function mountAgents({ anchor, runButton, selection, environments }) {
  envs = environments;
  host = document.createElement('section');
  host.id = 'qa-agents';
  host.setAttribute('aria-label', 'QA agents');
  host.className = 'bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-md';
  host.innerHTML = `
    <header class="flex flex-wrap items-center justify-between gap-gutter-md border-b border-outline-variant pb-gutter-sm">
      <div>
        <h2 class="font-headline text-headline-sm text-on-surface" data-design-text-token="headline-sm">QA Agents</h2>
        <p class="font-body text-body-sm text-on-surface-variant" data-design-text-token="body-sm">Saved check bundles that run the whole QA pass (preflight → suites → triage → gates → notify), on demand or on a schedule</p>
      </div>
      <div class="flex items-center gap-gutter-sm">
        <span data-count class="font-mono text-mono-sm text-on-surface-variant tabular-nums"></span>
        <button type="button" data-new data-requires="run" class="inline-flex items-center gap-gutter-xs px-gutter-md py-1 rounded bg-primary text-on-primary font-label text-label-md hover:opacity-90">${icon('add')}New agent</button>
      </div>
    </header>
    <div data-templates class="flex flex-wrap items-center gap-gutter-sm"><span class="font-label text-label-md text-on-surface-variant mr-1">Templates:</span></div>
    <div data-list class="flex flex-col gap-gutter-sm"><p class="font-mono text-mono-sm text-on-surface-variant">Loading agents…</p></div>`;
  anchor.after(host);

  const save = document.createElement('button');
  save.type = 'button';
  save.dataset.requires = 'run';
  save.className = `${BTN} py-gutter-md`;
  save.innerHTML = `${icon('smart_toy')}<span>Save as QA Agent</span>`;
  runButton.before(save);
  save.addEventListener('click', () => {
    if (save.dataset.gated) return;
    const s = selection();
    editAgent({ envId: s.envId || envs[0]?.id, suites: s.types, browsers: s.browsers, workers: s.workers, retries: s.retries, scope: s.grep ? { grep: s.grep } : {} });
  });

  host.querySelector('[data-new]').addEventListener('click', (e) => { if (!e.currentTarget.dataset.gated) editAgent(); });
  host.addEventListener('click', onAction);

  try {
    cat = await api('/agents/catalogue');
    const t = host.querySelector('[data-templates]');
    for (const tpl of cat.templates) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.requires = 'run';
      b.title = tpl.description;
      b.className = 'px-gutter-md py-1 rounded bg-surface-container border border-outline-variant text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high font-label text-label-md transition-colors duration-state-change';
      b.textContent = tpl.name;
      b.dataset.agentTemplate = tpl.id;
      b.addEventListener('click', (ev) => {
        ev.stopImmediatePropagation();
        if (b.dataset.gated) return;
        const { id, ...rest } = tpl;
        editAgent({ ...rest, template: id, envId: selection().envId || envs[0]?.id });
      });
      t.append(b);
    }
  } catch (e) {
    toast(`Could not load agent catalogue: ${e.message}`, 'error');
  }
  if (!can('run')) host.querySelector('[data-templates]').hidden = true;

  let t;
  onMessage((msg) => {
    if (msg.channel === 'global' && msg.event.type === 'agent:update') { clearTimeout(t); t = setTimeout(refresh, 300); }
  });
  await refresh();
}
