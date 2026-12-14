/**
 * Exploratory testing: launcher (Runner screen) and the "Bugs found" view (Reports screen).
 * The explorer is deterministic for a seed; the same seed replays the same session.
 */
import { $, $$, api, BADGE, esc, modal, toast } from './core.js';

const SEV = { critical: BADGE.fail, major: BADGE.flaky, minor: BADGE.idle };
const INPUT = 'w-full rounded bg-surface-container-low border border-outline-variant px-gutter-md py-gutter-sm font-mono text-mono-sm text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none';
const CB = 'rounded border-outline bg-surface-container text-primary focus:ring-primary';
const chip = (name, label, checked) => `<label class="inline-flex items-center gap-gutter-xs px-gutter-sm py-1 rounded bg-surface-container-low border border-outline-variant font-label text-label-md text-on-surface"><input type="checkbox" name="${name}" value="${esc(label.value ?? label)}" ${checked ? 'checked' : ''} class="${CB}">${esc(label.label ?? label)}</label>`;

/** Mounts the Exploratory Testing card after `anchor`. `currentEnv()` returns the runner's selected environment id. */
export function mountExplore({ anchor, currentEnv, environments }) {
  const host = document.createElement('section');
  host.id = 'explore';
  host.setAttribute('aria-label', 'Exploratory testing');
  host.className = 'bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-md';
  host.innerHTML = `
    <header class="flex flex-wrap items-center justify-between gap-gutter-md border-b border-outline-variant pb-gutter-sm">
      <div>
        <h2 class="font-headline text-headline-sm text-on-surface" data-design-text-token="headline-sm">Exploratory Testing</h2>
        <p class="font-body text-body-sm text-on-surface-variant" data-design-text-token="body-sm">Crawls the app as each role, fuzzes forms with hostile input and clicks through controls to find bugs nobody wrote a test for: 5xx errors, broken links, JS errors, XSS, leaked stack traces, broken images, slow pages and WCAG violations</p>
      </div>
      <button type="button" data-start data-requires="run" class="inline-flex items-center gap-gutter-xs px-gutter-md py-1 rounded bg-primary text-on-primary font-label text-label-md hover:opacity-90">
        <span class="material-symbols-outlined text-[18px]" aria-hidden="true">travel_explore</span>Start exploring</button>
    </header>
    <form class="grid grid-cols-1 md:grid-cols-12 gap-gutter-md items-end" onsubmit="return false">
      <fieldset class="md:col-span-4 flex flex-col gap-gutter-xs"><legend class="font-label text-label-md text-on-surface-variant mb-gutter-xs">Explore as</legend>
        <div class="flex flex-wrap gap-gutter-sm">${chip('roles', { value: 'anonymous', label: 'Anonymous' }, true)}${chip('roles', { value: 'customer', label: 'Customer' }, true)}${chip('roles', { value: 'admin', label: 'Admin' }, false)}</div>
      </fieldset>
      <label class="md:col-span-2 flex flex-col gap-gutter-xs"><span class="font-label text-label-md text-on-surface-variant">Max pages</span><input name="maxPages" type="number" min="1" max="500" value="40" class="${INPUT}"></label>
      <label class="md:col-span-2 flex flex-col gap-gutter-xs"><span class="font-label text-label-md text-on-surface-variant">Actions per page</span><input name="maxActionsPerPage" type="number" min="0" max="50" value="6" class="${INPUT}"></label>
      <label class="md:col-span-2 flex flex-col gap-gutter-xs"><span class="font-label text-label-md text-on-surface-variant">Start paths</span><input name="start" value="/" placeholder="/, /catalog" class="${INPUT}"></label>
      <label class="md:col-span-2 flex flex-col gap-gutter-xs"><span class="font-label text-label-md text-on-surface-variant">Seed (replay)</span><input name="seed" type="number" min="0" placeholder="random" class="${INPUT}"></label>
      <div class="md:col-span-12 flex flex-wrap gap-gutter-sm">
        ${chip('fuzz', { value: '1', label: 'Fuzz forms (XSS, SQL, long, unicode, negative)' }, true)}
        ${chip('a11y', { value: '1', label: 'WCAG audit every page' }, true)}
        ${chip('allowDestructive', { value: '1', label: 'Allow destructive actions (never on read-only envs)' }, false)}
      </div>
    </form>`;
  anchor.after(host);
  const form = $('form', host);
  const destructive = $('[name="allowDestructive"]', form);
  const syncReadOnly = () => {
    const env = environments.find((e) => e.id === currentEnv());
    destructive.disabled = !!env?.readOnly;
    if (env?.readOnly) destructive.checked = false;
    destructive.closest('label').title = env?.readOnly ? `${env.name} is read-only: the explorer never submits destructive actions there` : '';
  };
  syncReadOnly();
  document.getElementById('env-select')?.addEventListener('change', syncReadOnly);

  $('[data-start]', host).addEventListener('click', async (e) => {
    if (e.currentTarget.dataset.gated) return;
    const roles = $$('[name="roles"]', form).filter((c) => c.checked).map((c) => c.value);
    if (!roles.length) return toast('Pick at least one role to explore as.', 'error');
    const body = {
      envId: currentEnv() || undefined, roles,
      maxPages: Number(form.maxPages.value), maxActionsPerPage: Number(form.maxActionsPerPage.value),
      start: form.start.value, seed: form.seed.value === '' ? undefined : Number(form.seed.value),
      fuzz: $('[name="fuzz"]', form).checked, a11y: $('[name="a11y"]', form).checked, allowDestructive: destructive.checked,
    };
    try {
      const r = await api('/explore', { method: 'POST', body });
      toast(`Exploring with seed ${r.seed} (re-use it to replay this session)`, 'success');
      location.href = `../live-execution-trace/LiveExecutionTrace.html?run=${encodeURIComponent(r.id)}`;
    } catch (err) { toast(`Exploration not started: ${err.message}`, 'error'); }
  });
}

/** "Bugs found" button + modal on the Reports screen for exploratory runs. */
export async function mountFindings({ headerRight, runId, onFile }) {
  const data = await api(`/runs/${encodeURIComponent(runId)}/findings`).catch(() => null);
  if (!data?.explore) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  const total = data.findings.length;
  btn.className = `inline-flex items-center gap-gutter-xs px-gutter-md py-1 rounded border border-outline-variant font-label text-label-md ${data.counts.critical ? BADGE.fail : data.counts.major ? BADGE.flaky : 'bg-surface-container-high text-on-surface'}`;
  btn.innerHTML = `<span class="material-symbols-outlined text-[16px]" aria-hidden="true">bug_report</span><span>Bugs found: ${total}</span>`;
  headerRight.prepend(btn);
  btn.addEventListener('click', () => showFindings(data, onFile));
}

/** Files one finding as a Jira / GitHub issue (once per tracker), or copies the markdown report when no tracker is ready. */
export async function fileBug(runId, finding) {
  const data = await api(`/runs/${encodeURIComponent(runId)}/findings`);
  const filed = data.filed.filter((b) => b.findingId === finding.id);
  if (!data.trackers.length) {
    return toast('No issue tracker is ready. An admin connects Jira or GitHub Issues under Environments & CI → Integrations.', 'error');
  }
  const out = await modal({
    title: `File bug: ${finding.title}`,
    subtitle: filed.length ? `Already filed: ${filed.map((b) => `<a class=\"text-secondary hover:underline\" target=\"_blank\" rel=\"noopener\" href=\"${esc(b.url)}\">${esc(b.key)}</a>`).join(', ')}` : 'Creates an issue with severity, steps to reproduce, the actual result and a link back to this run.',
    fields: [{ name: 'tracker', label: 'Tracker', type: 'select', value: data.trackers[0].id, options: data.trackers.map((t) => ({ value: t.id, label: t.name })) }],
    submitLabel: 'File bug',
    onSubmit: (v) => api(`/runs/${encodeURIComponent(runId)}/findings/${encodeURIComponent(finding.id)}/file`, { method: 'POST', body: { tracker: v.tracker } }),
  });
  if (!out) return;
  toast(` ${out.key}`, 'success');
  window.open(out.url, '_blank', 'noopener');
}

function showFindings(data, onFile) {
  const rows = data.findings.map((f) => `
    <li class="flex flex-col gap-gutter-xs border-b border-outline-variant pb-gutter-sm" data-finding="${esc(f.id)}">
      <div class="flex flex-wrap items-center gap-gutter-sm">
        <span class="px-gutter-sm py-0.5 rounded-sm font-mono text-mono-sm ${SEV[f.severity]}">${esc(f.severity.toUpperCase())}</span>
        <span class="font-mono text-mono-sm text-on-surface-variant">${esc(f.kind)} · ${esc(f.role)}</span>
        <span class="font-label text-label-lg text-on-surface">${esc(f.title)}</span>
      </div>
      <a class="font-mono text-mono-sm text-secondary hover:underline break-all" href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.url)}</a>
      <ol class="list-decimal pl-gutter-xl font-body text-body-sm text-on-surface">${f.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
      ${f.detail ? `<pre class="p-gutter-sm rounded bg-surface-container-low border border-outline-variant font-mono text-mono-sm text-on-surface-variant whitespace-pre-wrap max-h-40 overflow-auto">${esc(f.detail)}</pre>` : ''}
      ${f.screenshotUrl ? `<a href="${esc(f.screenshotUrl)}" target="_blank" rel="noopener"><img src="${esc(f.screenshotUrl)}" alt="Screenshot of ${esc(f.title)}" class="max-h-48 rounded border border-outline-variant"></a>` : ''}
      ${onFile ? `<div><button type="button" data-file="${esc(f.id)}" data-requires="run" class="inline-flex items-center gap-gutter-xs px-gutter-md py-1 rounded bg-surface-container-high border border-outline-variant text-on-surface font-label text-label-md hover:bg-surface-container-highest"><span class="material-symbols-outlined text-[16px]" aria-hidden="true">assignment_add</span>File bug</button></div>` : ''}
    </li>`).join('');
  const summary = data.summary.map((s) => `${s.role}: ${s.pages} pages, ${s.actions} actions`).join(' · ');
  modal({
    title: `Bugs found · ${data.counts.critical} critical, ${data.counts.major} major, ${data.counts.minor} minor`,
    subtitle: `${esc(summary)} · seed ${esc(data.explore.seed)} (re-run with the same seed to reproduce the session)`,
    wide: true, submitLabel: 'Close',
    extra: `<ol class="flex flex-col gap-gutter-md">${rows || '<li class="font-body text-body-sm text-on-surface-variant">No bugs found in this session. Try more pages, more actions, other roles or another seed.</li>'}</ol>`,
  });
  if (onFile) {
    document.querySelectorAll('[data-file]').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.gated) return;
      onFile(data.runId, data.findings.find((f) => f.id === b.dataset.file));
    }));
  }
}
