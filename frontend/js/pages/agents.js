// QA agents: saved test passes for this project (which types of testing, where, quality gates) that run on
// demand or on a schedule. Agents on the left, the selected agent's executions and live pipeline on the right.
import { $, $$, api, html, icon, render, busy, empty, badge, fmtAgo, fmtDate, fmtMs, modal, toast, confirmDialog, onSocket } from '../lib.js';
import { state, pp, can } from '../state.js';
import { PLATFORM_LABEL } from '../components/workflow.js';

const EXEC = { running: 'running', passed: 'pass', failed: 'fail', error: 'fail', aborted: '' };
const STEP_ICON = { pending: 'radio_button_unchecked', running: 'progress_activity', passed: 'check_circle', failed: 'cancel', skipped: 'do_not_disturb_on' };
const CRON_PRESETS = [['0 * * * *', 'Every hour'], ['0 2 * * *', 'Nightly at 02:00'], ['0 7 * * 1-5', 'Weekdays at 07:00'], ['0 6 * * 1', 'Mondays at 06:00'], ['*/30 9-18 * * 1-5', 'Every 30 min, office hours']];
const BROWSER_LABEL = { chromium: 'Chromium', firefox: 'Firefox', webkit: 'WebKit (Safari)', chrome: 'Chrome', edge: 'Edge', 'mobile-chrome': 'Mobile Chrome', 'mobile-safari': 'Mobile Safari' };
const TYPE_LABEL = (t) => t.replace(/-/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

export default async function agentsPage(root, ctx) {
  ctx.fill();
  const tab = ctx.params.tab ?? 'agents';
  const edit = can('run');
  let data = await api(pp('/agents'));
  let sel = ctx.query.id ?? data.agents[0]?.id;
  let openExec = null;

  render(root, html`${ctx.head('QA agents', 'Saved test passes that run by themselves: pick the types of testing, where to run, gates and a schedule.', edit ? html`<button class="btn primary" data-new>${icon('add', 'sm')} New agent</button>` : '')}
    <div class="tabs" role="tablist" style="margin-bottom:12px">${[['agents', 'Agents', 'smart_toy', '/agents'], ['schedules', 'Schedules', 'schedule', '/agents/schedules']].map(([id, l, ic, href]) => html`<a class="btn ghost" style="border-radius:0;border-bottom:2px solid ${id === tab ? 'var(--primary)' : 'transparent'}" href="#${href}" aria-selected="${id === tab}">${icon(ic, 'sm')}${l}</a>`)}</div>
    <div class="grow" data-body style="min-height:0;display:flex;flex-direction:column"></div>`);
  const body = $('[data-body]', root);

  const agentCard = (a) => html`<button type="button" class="list-item ${a.id === sel ? 'selected' : ''}" data-agent="${a.id}" style="align-items:flex-start">
    ${icon('smart_toy', `sm ${a.enabled ? '' : 'muted'}`)}
    <span class="grow col" style="gap:2px;min-width:0"><span class="label-lg truncate">${a.name}</span>
      <span class="muted body-sm truncate">${a.suites.map(TYPE_LABEL).join(', ') || a.scope?.grep || '–'}</span>
      <span class="muted label-sm">${a.schedule.enabled && a.nextRunAt ? html`${icon('schedule', 'sm')} next ${fmtDate(a.nextRunAt)}` : 'On demand'}</span></span>
    <span class="col" style="align-items:flex-end;gap:4px">${a.running ? badge('running', 'running') : a.lastExecution ? badge(a.lastExecution.status, EXEC[a.lastExecution.status]) : badge('new', '')}${a.enabled ? '' : html`<span class="muted label-sm">disabled</span>`}</span></button>`;

  const execView = (e) => html`<div class="col gap-sm">
    <div class="row gap-sm">${badge(e.status, EXEC[e.status])}<span class="label-lg grow">${e.verdict ?? 'Running…'}</span>${e.runId ? html`<a class="btn sm" href="#/runs/${e.runId}">${icon('monitoring', 'sm')} Run</a>` : ''}</div>
    <div class="muted body-sm">${e.trigger} · ${e.actor} · started ${fmtAgo(e.startedAt)}${e.finishedAt ? ` · took ${fmtMs(e.finishedAt - e.startedAt)}` : ''}</div>
    <ol class="col gap-xs" style="list-style:none;margin:0;padding:0">${e.steps.map((s) => html`<li class="row gap-sm" style="align-items:flex-start">${icon(STEP_ICON[s.status], `sm ${s.status === 'passed' ? 'ok' : s.status === 'failed' ? 'err' : 'muted'}`)}
      <span class="grow col" style="gap:0"><span class="label-lg">${s.label}${s.runId ? html` <a class="mono-sm" href="#/runs/${s.runId}">${s.runId}</a>` : ''}</span>${s.detail ? html`<span class="muted body-sm">${s.detail}</span>` : ''}</span>
      ${s.finishedAt && s.startedAt ? html`<span class="muted label-sm">${fmtMs(s.finishedAt - s.startedAt)}</span>` : ''}</li>`)}</ol></div>`;

  const drawAgents = () => {
    const a = data.agents.find((x) => x.id === sel);
    const execs = data.executions.filter((e) => e.agentId === sel);
    const ex = execs.find((e) => e.id === openExec) ?? execs[0];
    render(body, data.agents.length ? html`<div class="grid grow" style="grid-template-columns:minmax(280px,360px) 1fr;min-height:0;gap:12px">
      <section class="card" style="min-height:0;display:flex;flex-direction:column"><div class="card-head">${icon('smart_toy', 'sm')}<span class="h-sm grow">Agents</span>${badge(String(data.agents.length), 'info')}</div>
        <div class="list scroll grow">${data.agents.map(agentCard)}</div></section>
      ${a ? html`<section class="card" style="min-height:0;display:flex;flex-direction:column">
        <div class="card-head">${icon('smart_toy', 'sm')}<span class="h-sm grow truncate">${a.name}</span>
          ${edit ? html`<label class="switch" title="${a.enabled ? 'Disable' : 'Enable'}"><input type="checkbox" data-enable ${a.enabled ? 'checked' : ''}><span></span></label>
          <button class="btn sm ghost" data-edit>${icon('edit', 'sm')} Edit</button><button class="btn sm ghost icon-only" data-del aria-label="Delete">${icon('delete', 'sm')}</button>
          ${a.running ? html`<button class="btn sm danger" data-abort>${icon('stop', 'sm')} Abort</button>` : html`<button class="btn sm primary" data-run ${a.enabled ? '' : 'disabled'}>${icon('play_arrow', 'sm')} Run now</button>`}` : ''}</div>
        <div class="card-body grid g4" style="border-bottom:1px solid var(--outline-variant)">
          <div class="col" style="gap:0"><span class="muted label-sm">Types of testing</span><span class="body-sm">${a.suites.map(TYPE_LABEL).join(', ') || '–'}${a.scope?.grep ? html` · tag <span class="mono-sm">${a.scope.grep}</span>` : ''}</span></div>
          <div class="col" style="gap:0"><span class="muted label-sm">${data.catalogue.mobile ? 'Devices' : 'Browsers'}</span><span class="body-sm">${data.catalogue.mobile ? `${a.app?.targets?.length ?? 0} target(s)` : a.browsers.map((b) => BROWSER_LABEL[b] ?? b).join(', ')}</span></div>
          <div class="col" style="gap:0"><span class="muted label-sm">Gates</span><span class="body-sm">pass ≥ ${a.gates.minPassRate}% · fail ≤ ${a.gates.maxFailures} · flaky ≤ ${a.gates.maxFlaky}</span></div>
          <div class="col" style="gap:0"><span class="muted label-sm">Schedule</span><span class="body-sm">${a.schedule.enabled ? html`<span class="mono-sm">${a.schedule.cron}</span> ${a.schedule.timezone}` : 'On demand only'}</span></div>
        </div>
        <div class="grid grow" style="grid-template-columns:260px 1fr;min-height:0">
          <div class="list scroll" style="border-right:1px solid var(--outline-variant)">${execs.length ? execs.map((e) => html`<button type="button" class="list-item ${e === ex ? 'selected' : ''}" data-exec="${e.id}">${badge(e.status, EXEC[e.status])}<span class="grow col" style="gap:0"><span class="body-sm">${fmtAgo(e.startedAt)}</span><span class="muted label-sm truncate">${e.trigger}</span></span></button>`) : html`<div class="muted body-sm" style="padding:12px">No executions yet.</div>`}</div>
          <div class="scroll" style="padding:16px">${ex ? execView(ex) : empty('play_circle', 'Not run yet', a.enabled ? 'Run it now, or give it a schedule.' : 'Enable the agent to run it.')}</div>
        </div></section>` : html`<section class="card">${empty('smart_toy', 'Pick an agent')}</section>`}
    </div>` : html`<section class="card grow">${empty('smart_toy', 'No QA agents yet', `An agent runs a saved test pass for ${state.project.name}: e.g. smoke every hour, full regression nightly.`, edit ? html`<button class="btn primary" data-new>${icon('add', 'sm')} New agent</button>` : '')}</section>`);
  };

  const drawSchedules = () => {
    const rows = [...data.agents].sort((x, y) => (x.nextRunAt ?? Infinity) - (y.nextRunAt ?? Infinity));
    render(body, html`<section class="card grow"><div class="card-body flush scroll grow">${rows.length ? html`<table class="table"><thead><tr><th>Agent</th><th>Enabled</th><th>Schedule</th><th>Time zone</th><th>Next run</th><th>Last result</th><th></th></tr></thead><tbody>
      ${rows.map((a) => html`<tr data-row="${a.id}"><td><a href="#/agents?id=${a.id}">${a.name}</a><div class="muted label-sm">${a.suites.map(TYPE_LABEL).join(', ')}</div></td>
        <td>${edit ? html`<label class="switch"><input type="checkbox" data-enable-row ${a.enabled ? 'checked' : ''}><span></span></label>` : a.enabled ? 'Yes' : 'No'}</td>
        <td>${a.schedule.enabled ? html`<span class="mono-sm">${a.schedule.cron}</span><div class="muted label-sm">${CRON_PRESETS.find((c) => c[0] === a.schedule.cron)?.[1] ?? ''}</div>` : html`<span class="muted">On demand</span>`}</td>
        <td>${a.schedule.timezone}</td><td>${a.enabled && a.schedule.enabled && a.nextRunAt ? fmtDate(a.nextRunAt) : html`<span class="muted">–</span>`}</td>
        <td>${a.lastExecution ? html`${badge(a.lastExecution.status, EXEC[a.lastExecution.status])} <span class="muted label-sm">${fmtAgo(a.lastExecution.startedAt)}</span>` : html`<span class="muted">never</span>`}</td>
        <td>${edit ? html`<button class="btn sm ghost" data-sched="${a.id}">${icon('schedule', 'sm')} Change</button>` : ''}</td></tr>`)}</tbody></table>`
      : empty('schedule', 'No agents to schedule', 'Create an agent first.')}</div></section>`);
  };
  const draw = () => (tab === 'schedules' ? drawSchedules() : drawAgents());
  const reload = async () => { data = await api(pp('/agents')); if (!data.agents.some((a) => a.id === sel)) sel = data.agents[0]?.id; draw(); };
  draw();

  const off = onSocket((m) => { if (m.channel === 'global' && m.event?.type === 'agent:update') { clearTimeout(off.t); off.t = setTimeout(() => root.isConnected ? reload() : off(), 400); } });

  const patch = (id, b) => api(pp(`/agents/${id}`), { method: 'PATCH', body: b });
  root.addEventListener('change', async (e) => {
    const t = e.target;
    const id = 'enable' in t.dataset ? sel : 'enableRow' in t.dataset ? t.closest('[data-row]').dataset.row : null;
    if (!id) return;
    try { await patch(id, { enabled: t.checked }); toast(t.checked ? 'Agent enabled' : 'Agent disabled', 'success'); await reload(); } catch (err) { toast(err.message, 'error'); t.checked = !t.checked; }
  });
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button,[data-agent]');
    if (!b) return;
    if (b.dataset.agent) { sel = b.dataset.agent; openExec = null; return draw(); }
    if (b.dataset.exec) { openExec = b.dataset.exec; return draw(); }
    if ('new' in b.dataset) { const r = await agentDialog(data.catalogue); if (r) { sel = r.id; await reload(); } return; }
    const a = data.agents.find((x) => x.id === (b.dataset.sched ?? sel));
    if (!a) return;
    if ('edit' in b.dataset) { if (await agentDialog(data.catalogue, a)) await reload(); return; }
    if (b.dataset.sched) { if (await scheduleDialog(a)) await reload(); return; }
    if ('run' in b.dataset) { const x = await busy(b, () => api(pp(`/agents/${a.id}/run`), { method: 'POST' }), 'Agent started'); if (x) { openExec = x.id; await reload(); } return; }
    if ('abort' in b.dataset) { await busy(b, () => api(pp(`/agents/${a.id}/abort`), { method: 'POST' }), 'Aborting…'); return reload(); }
    if ('del' in b.dataset && await confirmDialog(`Delete agent "${a.name}"?`, 'Its schedule stops. Past runs stay in Runs.', { confirmLabel: 'Delete' })) {
      await busy(b, () => api(pp(`/agents/${a.id}`), { method: 'DELETE' }), 'Agent deleted'); sel = null; await reload();
    }
  });
}

async function scheduleDialog(a) {
  return modal({
    title: `Schedule · ${a.name}`, submitLabel: 'Save schedule',
    fields: [
      { name: 'enabled', label: 'Run on a schedule', type: 'switch', value: a.schedule.enabled },
      { name: 'preset', label: 'Preset', type: 'select', value: CRON_PRESETS.some((c) => c[0] === a.schedule.cron) ? a.schedule.cron : '', options: [['', 'Custom'], ...CRON_PRESETS] },
      { name: 'cron', label: 'Cron expression', value: a.schedule.cron, mono: true, placeholder: '0 2 * * *', hint: 'minute hour day-of-month month day-of-week; at most every 5 minutes.' },
      { name: 'timezone', label: 'Time zone', value: a.schedule.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone, mono: true },
    ],
    onMount: (form) => form.elements.preset.addEventListener('change', (e) => { if (e.target.value) form.elements.cron.value = e.target.value; }),
    onSubmit: (v) => api(pp(`/agents/${a.id}`), { method: 'PATCH', body: { schedule: { enabled: !!v.enabled, cron: v.cron.trim(), timezone: v.timezone.trim() || 'UTC' } } }),
  });
}

async function agentDialog(cat, a) {
  const p = state.project;
  const mobile = cat.mobile;
  const platform = p.platforms[0];
  const [envs, lab, perfTests] = await Promise.all([mobile ? [] : api('/environments').catch(() => []), mobile ? api('/devices/lab').catch(() => ({ targets: [], builds: [] })) : null, api(pp('/perf/tests')).catch(() => [])]);
  const targets = mobile ? (lab.targets ?? []).filter((t) => t.platform === platform) : [];
  const builds = mobile ? (lab.builds ?? []).filter((b) => b.platform === platform) : [];
  const v = a ?? { name: '', description: '', suites: cat.types.includes('smoke') ? ['smoke'] : cat.types.slice(0, 1), browsers: ['chromium'], checks: ['preflight', 'triage', 'gates'], gates: { minPassRate: 100, maxFailures: 0, maxFlaky: 3, maxDurationMin: 0 }, workers: 2, retries: 1, envId: '', schedule: { enabled: false, cron: '0 2 * * *', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }, scope: {} };
  const tpl = cat.templates.filter((t) => t.suites.length);
  return modal({
    title: a ? `Edit ${a.name}` : 'New QA agent', subtitle: `${p.name} · ${PLATFORM_LABEL[platform]} · runs approved automated test cases`, wide: true, submitLabel: a ? 'Save agent' : 'Create agent',
    body: html`${a || !tpl.length ? '' : html`<div class="row gap-xs wrap" style="margin-bottom:12px"><span class="muted body-sm">Start from:</span>${tpl.map((t) => html`<button type="button" class="chip" data-tpl="${t.id}" title="${t.description}">${t.name}</button>`)}</div>`}
      <div class="grid g2">
        <div class="field"><label>Name *</label><input class="input" name="name" value="${v.name}" required maxlength="80" placeholder="Nightly regression"></div>
        <div class="field"><label>Description</label><input class="input" name="description" value="${v.description}" maxlength="300"></div>
        <div class="field" style="grid-column:1/-1"><span class="label">Types of testing *</span><div class="row wrap gap-md">${cat.types.map((t) => html`<label class="check"><input type="checkbox" name="suites[]" value="${t}" ${v.suites.includes(t) ? 'checked' : ''}> ${TYPE_LABEL(t)}</label>`)}</div></div>
        <div class="field"><label>Extra tag filter</label><input class="input mono" name="grep" value="${v.scope?.grep ?? ''}" placeholder="@checkout (optional)"></div>
        ${mobile ? html`<div class="field"><label>App build *</label><select class="select" name="buildId">${builds.map((b) => html`<option value="${b.id}" ${a?.app?.buildId === b.id ? 'selected' : ''}>${b.name}</option>`)}${builds.length ? '' : html`<option value="">No builds uploaded</option>`}</select></div>
          <div class="field" style="grid-column:1/-1"><span class="label">Devices *</span><div class="row wrap gap-md">${targets.length ? targets.map((t) => html`<label class="check"><input type="checkbox" name="targets[]" value="${t.id}" ${a?.app?.targets?.includes(t.id) ? 'checked' : ''}> ${t.name}</label>`) : html`<span class="muted body-sm">No ${PLATFORM_LABEL[platform]} devices registered.</span>`}</div></div>`
        : html`<div class="field"><label>Target</label><select class="select" name="envId"><option value="">Project URL · ${p.baseUrl || 'not set'}</option>${envs.map((e) => html`<option value="${e.id}" ${v.envId === e.id ? 'selected' : ''}>${e.name} · ${e.baseURL}</option>`)}</select></div>
          <div class="field" style="grid-column:1/-1"><span class="label">Browsers *</span><div class="row wrap gap-md">${cat.browsers.map((b) => html`<label class="check"><input type="checkbox" name="browsers[]" value="${b}" ${v.browsers.includes(b) ? 'checked' : ''}> ${BROWSER_LABEL[b] ?? b}</label>`)}</div></div>`}
        <div class="field" style="grid-column:1/-1"><span class="label">Pipeline</span><div class="row wrap gap-md">${cat.checks.filter((c) => c.id !== 'freshAuth').map((c) => html`<label class="check" title="${c.description}"><input type="checkbox" name="checks[]" value="${c.id}" ${v.checks.includes(c.id) ? 'checked' : ''}> ${c.label}</label>`)}</div></div>
        <div class="field" style="grid-column:1/-1" data-perf-pick><span class="label">Performance tests <span class="muted">(run by the Performance step)</span></span><div class="row wrap gap-md">${perfTests.length ? perfTests.map((t) => html`<label class="check"><input type="checkbox" name="perfTests[]" value="${t.id}" ${v.perfTests?.includes(t.id) ? 'checked' : ''}> ${t.name} <span class="muted label-sm">${t.tool === 'k6' ? 'k6' : 'JMeter'}</span></label>`) : html`<span class="muted body-sm">No performance tests yet. Add them under Quality › Performance.</span>`}</div></div>
        <div class="field"><label>Minimum pass rate %</label><input class="input" type="number" min="0" max="100" name="minPassRate" value="${v.gates.minPassRate}"></div>
        <div class="field"><label>Max failures · max flaky</label><div class="row gap-sm"><input class="input" type="number" min="0" name="maxFailures" value="${v.gates.maxFailures}"><input class="input" type="number" min="0" name="maxFlaky" value="${v.gates.maxFlaky}"></div></div>
        <div class="field"><label>Workers · retries</label><div class="row gap-sm"><input class="input" type="number" min="1" name="workers" value="${v.workers}"><input class="input" type="number" min="0" max="5" name="retries" value="${v.retries}"></div></div>
        <div class="field"><label>Schedule</label><div class="row gap-sm"><label class="switch" title="Run on a schedule"><input type="checkbox" name="schedEnabled" ${v.schedule.enabled ? 'checked' : ''}><span></span></label>
          <select class="select" name="cron">${CRON_PRESETS.map(([c, l]) => html`<option value="${c}" ${v.schedule.cron === c ? 'selected' : ''}>${l}</option>`)}${CRON_PRESETS.some((c) => c[0] === v.schedule.cron) ? '' : html`<option value="${v.schedule.cron}" selected>${v.schedule.cron}</option>`}</select></div><span class="hint">Custom cron and time zone: Schedules tab.</span></div>
      </div>`,
    onMount: (form) => {
      const perfBox = $('[name="checks[]"][value="perf"]', form);
      const syncPerf = () => { $('[data-perf-pick]', form).hidden = !perfBox?.checked; };
      perfBox?.addEventListener('change', syncPerf); syncPerf();
      $$('[data-tpl]', form).forEach((b) => b.addEventListener('click', () => {
      const t = tpl.find((x) => x.id === b.dataset.tpl);
      form.elements.name.value = t.name; form.elements.description.value = t.description;
      $$('[name="suites[]"]', form).forEach((c) => { c.checked = t.suites.includes(c.value); });
      $$('[name="browsers[]"]', form).forEach((c) => { c.checked = t.browsers.includes(c.value); });
      $$('[name="checks[]"]', form).forEach((c) => { c.checked = t.checks.includes(c.value); });
      form.elements.minPassRate.value = t.gates.minPassRate; form.elements.maxFailures.value = t.gates.maxFailures; form.elements.maxFlaky.value = t.gates.maxFlaky;
      form.elements.cron.value = t.schedule.cron;
      syncPerf();
    }));
    },
    onSubmit: async (f) => {
      if (!f.name?.trim()) throw new Error('Name is required.');
      const body = {
        name: f.name.trim(), description: f.description, suites: f.suites ?? [], browsers: f.browsers ?? [], checks: f.checks ?? [],
        perfTests: f.perfTests ?? [],
        scope: { grep: f.grep?.trim() || '' }, envId: f.envId || '', workers: Number(f.workers), retries: Number(f.retries),
        gates: { minPassRate: Number(f.minPassRate), maxFailures: Number(f.maxFailures), maxFlaky: Number(f.maxFlaky), maxDurationMin: v.gates.maxDurationMin ?? 0 },
        schedule: { enabled: !!f.schedEnabled, cron: f.cron, timezone: v.schedule.timezone || 'UTC' },
        ...(mobile ? { app: { buildId: f.buildId, targets: f.targets ?? [] } } : {}),
      };
      return a ? api(pp(`/agents/${a.id}`), { method: 'PATCH', body }) : api(pp('/agents'), { method: 'POST', body });
    },
  });
}
