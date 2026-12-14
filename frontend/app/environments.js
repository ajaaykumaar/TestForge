import { $, $$, api, BADGE, can, esc, hydrateShell, modal, onMessage, requires, session, subscribe, toast } from './core.js';

const cardsGrid = $('main section.grid');
const secretsSection = $$('main section').find((s) => /Encrypted Secrets/.test(s.querySelector('h2')?.textContent ?? ''));
const triggersSection = $$('main section').find((s) => /Webhook Triggers/.test(s.querySelector('h2')?.textContent ?? ''));
const addSecretBtn = requires($('header button', secretsSection), 'admin');
const secretsBody = $('tbody', secretsSection);
const triggersList = triggersSection.querySelector('div.flex.flex-col');

const btn = 'px-gutter-md py-1 rounded bg-surface-container-high border border-outline-variant text-on-surface font-label text-label-md hover:bg-surface-container-highest';

function authLine(env) {
  if (env.readOnly && !env.credentials.admin && !env.credentials.customer) return 'Storage: Anonymous synthetic probe';
  const parts = env.auth.filter((a) => env.credentials[a.role]).map((a) =>
    `${a.file}${a.valid ? ` (${a.hoursLeft ?? '?'}h left)` : a.authenticated ? ' (expired)' : ' (not yet created)'}`);
  return parts.length ? `Storage: ${parts.join(' · ')}` : 'Storage: no credentials (anonymous)';
}

function envBadge(env) {
  if (env.readOnly) return { text: 'READ-ONLY', cls: BADGE.info };
  const withCreds = env.auth.filter((a) => env.credentials[a.role]);
  if (!withCreds.length) return { text: 'ANONYMOUS', cls: BADGE.idle };
  return withCreds.every((a) => a.valid) ? { text: 'VALID', cls: BADGE.pass } : { text: 'REFRESH', cls: BADGE.flaky };
}

async function renderEnvs() {
  const envs = await api('/environments');
  cardsGrid.innerHTML = envs.map((e) => {
    const b = envBadge(e);
    return `<article data-component-id="card-action" data-component-type="card" data-component-variant="action" class="bg-surface-container border border-outline-variant rounded-md p-gutter-lg flex flex-col justify-between gap-gutter-md">
      <header class="flex items-start justify-between gap-gutter-sm">
        <div class="min-w-0">
          <h2 class="font-headline text-headline-sm text-on-surface">${esc(e.name)}</h2>
          <p class="font-mono text-mono-sm text-on-surface-variant truncate">${esc(e.baseURL)}</p>
        </div>
        <span class="font-mono text-mono-sm ${b.cls} px-gutter-sm py-0.5 rounded-sm">${b.text}</span>
      </header>
      <div class="font-mono text-mono-sm text-on-surface-variant">${esc(authLine(e))}</div>
      <footer class="flex items-center justify-end gap-gutter-sm pt-gutter-sm border-t border-outline-variant">
        <button type="button" data-requires="admin" data-act="edit" data-id="${esc(e.id)}" class="${btn}">Edit</button>
        <button type="button" data-requires="run" data-act="probe" data-id="${esc(e.id)}" class="${btn}">Test Probe</button>
        ${e.credentials.admin || e.credentials.customer ? `<button type="button" data-requires="run" data-act="refresh" data-id="${esc(e.id)}" class="${btn}">Refresh Auth</button>` : ''}
      </footer>
    </article>`;
  }).join('') + `
    <button type="button" data-requires="admin" data-act="new" class="bg-surface-container border border-dashed border-outline rounded-md p-gutter-lg flex flex-col items-center justify-center gap-gutter-sm text-on-surface-variant hover:text-on-surface hover:border-primary transition-colors duration-state-change min-h-[160px]">
      <span class="material-symbols-outlined text-[24px]" aria-hidden="true">add</span>
      <span class="font-label text-label-lg">Add environment</span>
      <span class="font-mono text-mono-sm">Base URL · credentials · read-only flag</span>
    </button>`;
  return envs;
}

async function editEnv(env) {
  const out = await modal({
    title: env ? `Edit ${env.name}` : 'Add environment',
    subtitle: 'Passwords are encrypted at rest (AES-256-GCM) and only injected into test processes.',
    fields: [
      { name: 'name', label: 'Name', value: env?.name ?? '', required: true, placeholder: 'Staging' },
      { name: 'baseURL', label: 'Base URL', value: env?.baseURL ?? '', required: true, placeholder: 'https://staging.example.com' },
      { name: 'readOnly', label: 'Read-only (production): skip @destructive tests', type: 'checkbox', value: env?.readOnly },
      { name: 'adminUser', label: 'Admin username', value: env?.credentials.admin?.username ?? '' },
      { name: 'adminPass', label: 'Admin password', type: 'password', placeholder: env?.credentials.admin?.hasPassword ? '•••••••• (unchanged)' : '' },
      { name: 'customerUser', label: 'Customer username', value: env?.credentials.customer?.username ?? '' },
      { name: 'customerPass', label: 'Customer password', type: 'password', placeholder: env?.credentials.customer?.hasPassword ? '•••••••• (unchanged)' : '' },
    ],
    submitLabel: env ? 'Save environment' : 'Add environment',
    extra: env ? `<button type="button" data-delete class="self-start font-label text-label-md text-error hover:underline">Delete environment</button>` : '',
    onSubmit: (v) => api(env ? `/environments/${env.id}` : '/environments', {
      method: env ? 'PUT' : 'POST',
      body: {
        name: v.name, baseURL: v.baseURL, readOnly: v.readOnly,
        credentials: {
          admin: { username: v.adminUser, password: v.adminPass || undefined },
          customer: { username: v.customerUser, password: v.customerPass || undefined },
        },
      },
    }),
  });
  if (out) { toast('Environment saved', 'success'); renderEnvs(); }
}

document.addEventListener('click', async (e) => {
  const del = e.target.closest('[data-delete]');
  if (del) {
    const id = document.querySelector('[data-editing]')?.dataset.editing;
    if (id && confirm('Delete this environment?')) { await api(`/environments/${id}`, { method: 'DELETE' }); location.reload(); }
  }
});

cardsGrid.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const envs = await api('/environments');
  const env = envs.find((x) => x.id === b.dataset.id);
  try {
    if (b.dataset.act === 'new') return editEnv(null);
    if (b.dataset.act === 'edit') {
      document.body.dataset.editing = env.id;
      document.body.setAttribute('data-editing', env.id);
      return editEnv(env);
    }
    if (b.dataset.act === 'probe') {
      b.textContent = 'Probing…';
      const r = await api(`/environments/${env.id}/probe`, { method: 'POST' });
      toast(r.ok ? `${env.name}: HTTP ${r.status} in ${r.ms}ms${r.csp ? ' · CSP present' : ''}` : `${env.name}: ${r.error ?? 'HTTP ' + r.status}`, r.ok ? 'success' : 'error');
      b.textContent = 'Test Probe';
    }
    if (b.dataset.act === 'refresh') {
      b.textContent = 'Refreshing…';
      b.disabled = true;
      const r = await api(`/environments/${env.id}/auth/refresh`, { method: 'POST' });
      subscribe(r.id);
      const off = onMessage((msg) => {
        if (msg.channel === 'run' && msg.runId === r.id && msg.event.type === 'run:finished') {
          off();
          toast(msg.event.status === 'passed' ? `storageState refreshed for ${env.name}` : `Auth refresh ${msg.event.status}. See the live view for ${r.id}`, msg.event.status === 'passed' ? 'success' : 'error');
          renderEnvs();
        }
      });
    }
  } catch (err) {
    toast(err.message, 'error');
  }
});

// ── Secrets ────────────────────────────────────────────────────────
async function renderSecrets() {
  await session;
  if (!can('admin')) {
    secretsBody.innerHTML = '<tr><td colspan="3" class="px-gutter-lg py-gutter-md font-body text-body-sm text-on-surface-variant">Secrets are visible to admins only.</td></tr>';
    return;
  }
  const list = await api('/secrets');
  secretsBody.innerHTML = list.length ? list.map((s) => `
    <tr>
      <td class="px-gutter-lg py-gutter-md text-on-surface">${esc(s.key)}</td>
      <td class="px-gutter-lg py-gutter-md text-on-surface-variant">${esc(s.masked)}</td>
      <td class="px-gutter-lg py-gutter-md text-right whitespace-nowrap">
        <button type="button" data-rotate="${esc(s.key)}" class="text-secondary hover:underline font-label text-label-md">Rotate</button>
        <button type="button" data-remove="${esc(s.key)}" class="ml-gutter-md text-on-surface-variant hover:text-error hover:underline font-label text-label-md">Delete</button>
      </td>
    </tr>`).join('')
    : `<tr><td colspan="3" class="px-gutter-lg py-gutter-md font-body text-body-sm text-on-surface-variant">No secrets yet. Add GITHUB_TOKEN to enable pull requests, SLACK_WEBHOOK_URL for alerts.</td></tr>`;
}

addSecretBtn.addEventListener('click', async () => {
  const out = await modal({
    title: 'Add secret',
    subtitle: 'Exposed to test processes as an environment variable. Never returned unmasked by the API.',
    fields: [
      { name: 'key', label: 'Key', required: true, placeholder: 'GITHUB_TOKEN' },
      { name: 'value', label: 'Value', type: 'password', required: true },
    ],
    submitLabel: 'Add Secret',
    onSubmit: (v) => api('/secrets', { method: 'POST', body: { key: v.key.trim().toUpperCase(), value: v.value } }),
  });
  if (out) { toast('Secret stored', 'success'); renderSecrets(); renderTriggers(); }
});

secretsBody.addEventListener('click', async (e) => {
  const rot = e.target.closest('[data-rotate]');
  const rem = e.target.closest('[data-remove]');
  if (rot) {
    const out = await modal({
      title: `Rotate ${rot.dataset.rotate}`,
      fields: [{ name: 'value', label: 'New value', type: 'password', required: true }],
      submitLabel: 'Rotate Secret',
      onSubmit: (v) => api(`/secrets/${rot.dataset.rotate}/rotate`, { method: 'POST', body: { value: v.value } }),
    });
    if (out) { toast('Secret rotated', 'success'); renderSecrets(); }
  }
  if (rem && confirm(`Delete secret ${rem.dataset.remove}?`)) {
    await api(`/secrets/${rem.dataset.remove}`, { method: 'DELETE' });
    renderSecrets();
  }
});

// ── CI, schedules, webhooks, GitHub ────────────────────────────────
async function renderTriggers() {
  const [list, gh, ai, trk, chat] = await Promise.all([api('/integrations'), api('/github/status').catch(() => ({})), api('/ai/providers').catch(() => []), api('/trackers').catch(() => []), api('/chat').catch(() => [])]);
  triggersList.innerHTML = list.map((i) => {
    let desc = i.description;
    let badge = i.enabled ? { text: 'ENABLED', cls: BADGE.pass } : { text: 'DISABLED', cls: BADGE.idle };
    if (i.kind === 'github') {
      desc = gh.configured
        ? `${gh.repo} → ${gh.baseBranch} · PR-only${gh.protectedBase === false ? ' · ⚠ base branch NOT protected' : gh.protectedBase ? ' · base protected' : ''}`
        : gh.error ?? (gh.repo ? 'Add secret GITHUB_TOKEN to connect' : 'Click to configure repository');
      badge = gh.configured ? { text: 'CONNECTED', cls: gh.protectedBase === false ? BADGE.flaky : BADGE.pass } : { text: 'SETUP', cls: BADGE.idle };
    }
    if (i.id === 'slack-pr') desc = `New PRs${i.settings?.notifyUpdates === 'true' ? ' + updates' : ''}${i.settings?.mention ? ` · mentions ${i.settings.mention}` : ''} · click to configure`;
    if (i.kind === 'schedule' && i.cron) desc = `${i.cron} UTC · ${(i.preset?.browsers ?? []).length} browsers`;
    if (i.kind === 'ai') {
      const p = ai.find((x) => x.integrationId === i.id);
      if (p) {
        desc = `AI test generation · ${p.model}${p.isDefault ? ' · default' : ''} · ${p.keyConfigured ? `key ${p.secretKey}` : `add secret ${p.secretKey}`}`;
        badge = !p.enabled ? { text: 'DISABLED', cls: BADGE.idle } : p.keyConfigured ? { text: p.isDefault ? 'DEFAULT' : 'READY', cls: BADGE.pass } : { text: 'NO KEY', cls: BADGE.flaky };
      }
    }
    const tr = trk.find((x) => x.id === i.id) ?? chat.find((x) => x.id === i.id);
    if (tr) {
      desc = i.kind === 'chat'
        ? `${i.settings?.digests ? ` · reports ${i.settings.digests} at ${i.settings.digestHour ?? 9}:00 ${i.settings.timezone ?? 'UTC'}` : ''}${tr.problems.length ? ` · ${tr.problems[0]}` : ''}`
        : tr.ready ? (i.id === 'jira' ? `Jira ${i.settings.project} · ${i.settings.baseUrl}` : `GitHub Issues ${i.settings.repo || 'repo of the GitHub integration'}`) : tr.problems.join(' · ');
      badge = !i.enabled ? { text: 'DISABLED', cls: BADGE.idle } : tr.ready ? { text: 'READY', cls: BADGE.pass } : { text: 'SETUP', cls: BADGE.flaky };
    }
    return `<button type="button" data-requires="admin" data-integration="${esc(i.id)}" class="w-full text-left p-gutter-md rounded bg-surface-container-low border border-outline-variant hover:border-outline flex items-center justify-between gap-gutter-sm transition-colors duration-state-change">
      <div class="min-w-0">
        <div class="font-label text-label-lg text-on-surface">${esc(i.name)}</div>
        <div class="font-mono text-mono-sm text-on-surface-variant truncate">${esc(desc)}</div>
      </div>
      <span class="px-gutter-sm py-0.5 rounded-sm ${badge.cls} font-mono text-mono-sm shrink-0">${badge.text}</span>
    </button>`;
  }).join('');
}

triggersList.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-integration]');
  if (!b) return;
  const list = await api('/integrations');
  const i = list.find((x) => x.id === b.dataset.integration);
  try {
    if (i.kind === 'github') {
      const out = await modal({
        title: 'GitHub repository (pull requests only)',
        subtitle: 'TestForge creates story branches and opens PRs. It never pushes to the base branch or any protected branch. Token: secret GITHUB_TOKEN (fine-grained: Contents + Pull requests read/write).',
        fields: [
          { name: 'repo', label: 'Repository (owner/name)', value: i.settings?.repo ?? '', required: true, placeholder: 'acme/web-e2e' },
          { name: 'baseBranch', label: 'Base branch (PR target)', value: i.settings?.baseBranch ?? '', placeholder: 'default branch' },
          { name: 'specRoot', label: 'Spec folder in repo', value: i.settings?.specRoot ?? 'framework/tests/generated', required: true },
        ],
        submitLabel: 'Save & verify',
        onSubmit: async (v) => {
          await api(`/integrations/github`, { method: 'PATCH', body: { enabled: true, settings: v } });
          const st = await api('/github/status');
          if (!st.configured) throw new Error(st.error ?? 'Saved. Add the GITHUB_TOKEN secret to connect.');
          return st;
        },
      });
      if (out) toast(`Connected to ${out.repo} (PRs into ${out.baseBranch})`, 'success');
    } else if (i.id === 'slack-pr') {
      const secretKeys = (await api('/secrets')).map((s) => s.key);
      const hook = secretKeys.includes('SLACK_PR_WEBHOOK_URL') ? 'SLACK_PR_WEBHOOK_URL' : secretKeys.includes('SLACK_WEBHOOK_URL') ? 'SLACK_WEBHOOK_URL (shared with failure alerts)' : null;
      const out = await modal({
        title: 'Slack notifications for pull requests',
        subtitle: `Posts the story, sprint/epic, spec files, last run result and a "Review PR" button when TestForge raises a PR. Webhook: ${hook ? `secret <b>${esc(hook)}</b>` : '<b>missing</b>. Add secret SLACK_PR_WEBHOOK_URL (a https://hooks.slack.com/… incoming webhook) under Secrets'}.`,
        fields: [
          { name: 'enabled', label: 'Enabled', type: 'checkbox', value: i.enabled },
          { name: 'notifyUpdates', label: 'Also notify when new commits update an open PR', type: 'checkbox', value: i.settings?.notifyUpdates === 'true' },
          { name: 'mention', label: 'Mention (optional)', value: i.settings?.mention ?? '', placeholder: '@here, U0123ABCD (user), S0456EFGH (user group)',
            hint: 'Slack member IDs are under Profile → ⋮ → Copy member ID; user-group IDs under the group\'s page.' },
          { name: 'sendTest', label: 'Send a test message after saving', type: 'checkbox', value: !!hook && !i.enabled },
        ],
        onSubmit: async (v) => {
          if (v.sendTest && !hook) throw new Error('Add secret SLACK_PR_WEBHOOK_URL (or SLACK_WEBHOOK_URL) under Secrets first, or untick "Send a test message".');
          await api('/integrations/slack-pr', { method: 'PATCH', body: { enabled: v.enabled, settings: { notifyUpdates: String(v.notifyUpdates), mention: v.mention.trim() } } });
          if (v.sendTest) await api('/integrations/slack-pr/test', { method: 'POST' });
          return v;
        },
      });
      if (out) toast(out.sendTest ? 'Saved. Test message posted to Slack.' : `Slack PR notifications ${out.enabled ? 'on' : 'off'}.`, 'success');
    } else if (i.kind === 'ai') {
      const p = (await api('/ai/providers')).find((x) => x.integrationId === i.id);
      const out = await modal({
        title: p.name,
        subtitle: `Used by <b>Generate with AI</b> on Test Cases (and the MCP tool). Generated specs pass the same guardrails as imported ones. ${esc(p.keyHelp)} Key status: ${p.keyConfigured ? `<b>${esc(p.secretKey)}</b> is set` : '<b>missing</b>. Add it under Secrets'}.`,
        fields: [
          { name: 'enabled', label: 'Enabled', type: 'checkbox', value: p.enabled },
          { name: 'isDefault', label: 'Default provider for test generation', type: 'checkbox', value: p.isDefault },
          { name: 'model', label: 'Model', value: p.model, required: true, hint: 'Any model id your key can use. Edit when the provider releases new models.' },
          ...(p.endpoint !== undefined ? [{ name: 'endpoint', label: 'Endpoint', value: p.endpoint ?? '', hint: 'Leave as is unless you use a regional or enterprise endpoint (HTTPS, provider hosts only).' }] : []),
          { name: 'test', label: 'Send a short test request after saving (uses a few tokens)', type: 'checkbox', value: p.keyConfigured && !p.enabled },
        ],
        submitLabel: 'Save',
        onSubmit: async (v) => {
          if (v.test && !p.keyConfigured) throw new Error(`Add secret ${p.secretKey} under Secrets first, or untick the test.`);
          const saved = await api(`/ai/providers/${p.id}`, { method: 'PATCH', body: { enabled: v.enabled, isDefault: v.isDefault, model: v.model, ...(v.endpoint !== undefined ? { endpoint: v.endpoint } : {}) } });
          if (v.test) {
            if (!v.enabled) throw new Error('Saved. Enable the provider to test it.');
            const r = await api(`/ai/providers/${p.id}/test`, { method: 'POST' });
            return { ...saved, tested: r };
          }
          return saved;
        },
      });
      if (out) toast(out.tested ? `${out.name}: ${out.tested.model} answered in ${out.tested.ms} ms` : `${out.name} ${out.enabled ? 'enabled' : 'disabled'}${out.isDefault ? ' (default)' : ''}`, 'success');
    } else if (i.kind === 'tracker') {
      const s = i.settings ?? {};
      const jira = i.id === 'jira';
      const out = await modal({
        title: i.name,
        subtitle: jira
          ? 'Import epics and stories (with acceptance criteria) and file bugs from exploratory findings. Cloud: account email + API token (id.atlassian.com → Security → API tokens) in secret <b>JIRA_API_TOKEN</b>. Data Center: a personal access token in the same secret; add its host to TF_TRACKER_EXTRA_HOSTS.'
          : 'Epics are issues labelled with the epic label; stories are their sub-issues or story-labelled issues with an <code>epic:&lt;number&gt;</code> label. Milestones become sprints. Token: secret <b>GITHUB_ISSUES_TOKEN</b> (Issues read/write), falling back to GITHUB_TOKEN.',
        fields: jira ? [
          { name: 'enabled', label: 'Enabled', type: 'checkbox', value: i.enabled },
          { name: 'deployment', label: 'Deployment', type: 'select', value: s.deployment ?? 'cloud', options: [{ value: 'cloud', label: 'Jira Cloud' }, { value: 'datacenter', label: 'Jira Data Center / Server' }] },
          { name: 'baseUrl', label: 'Site URL', value: s.baseUrl ?? '', placeholder: 'https://acme.atlassian.net' },
          { name: 'project', label: 'Project key', value: s.project ?? '', placeholder: 'CHK' },
          { name: 'email', label: 'Account email (Cloud)', value: s.email ?? '' },
          { name: 'storyTypes', label: 'Story issue types', value: s.storyTypes ?? 'Story', hint: 'Comma-separated, e.g. Story, Task' },
          { name: 'bugType', label: 'Bug issue type', value: s.bugType ?? 'Bug' },
          { name: 'sprintField', label: 'Sprint field id', value: s.sprintField ?? '', hint: 'Usually customfield_10020 on Cloud' },
          { name: 'criteriaField', label: 'Acceptance-criteria field id (optional)', value: s.criteriaField ?? '', hint: 'Empty: read the "Acceptance criteria" section or Given/When/Then lines of the description' },
        ] : [
          { name: 'enabled', label: 'Enabled', type: 'checkbox', value: i.enabled },
          { name: 'repo', label: 'Repository (owner/name)', value: s.repo ?? '', placeholder: 'empty = the GitHub integration repo' },
          { name: 'epicLabel', label: 'Epic label', value: s.epicLabel ?? 'epic' },
          { name: 'storyLabel', label: 'Story label', value: s.storyLabel ?? 'story' },
          { name: 'keyPrefix', label: 'Key prefix', value: s.keyPrefix ?? 'GH', hint: 'Issue #42 becomes GH-42 (story keys and branches)' },
          { name: 'bugLabels', label: 'Labels for filed bugs', value: s.bugLabels ?? 'bug,testforge' },
        ],
        submitLabel: 'Save',
        onSubmit: (v) => api(`/trackers/${i.id}`, { method: 'PATCH', body: v }),
      });
      if (out) toast(out.ready ? ` ready` : `Saved. Still needed: ${out.problems.join(', ')}`, out.ready ? 'success' : 'info');
    } else if (i.kind === 'chat') {
      const s = i.settings ?? {};
      const ch = (await api('/chat')).find((x) => x.id === i.id);
      const ev = (s.events ?? '').split(',');
      const dg = (s.digests ?? '').split(',');
      const out = await modal({
        title: i.name,
        subtitle: `Webhook: secret <b>${esc(ch.secret)}</b> ${ch.problems.length ? `(<b>${esc(ch.problems[0])}</b>)` : '(set)'}. ${i.id === 'gchat' ? 'In Google Chat: space → Apps &amp; integrations → Webhooks.' : 'In Teams: channel → Workflows → "Post to a channel when a webhook request is received".'}`,
        fields: [
          { name: 'enabled', label: 'Enabled', type: 'checkbox', value: i.enabled },
          { name: 'pr', label: 'Pull requests raised', type: 'checkbox', value: ev.includes('pr') },
          { name: 'bug', label: 'Bugs filed', type: 'checkbox', value: ev.includes('bug') },
          { name: 'run', label: 'Test run status', type: 'checkbox', value: ev.includes('run') },
          { name: 'device', label: 'Admin notices (new devices, emulators, simulators)', type: 'checkbox', value: ev.includes('device') },
          { name: 'runs', label: 'Which runs', type: 'select', value: s.runs ?? 'failed', options: [{ value: 'failed', label: 'Failed, flaky or errored only' }, { value: 'all', label: 'Every finished run' }] },
          { name: 'daily', label: 'Daily QA report', type: 'checkbox', value: ev.includes('digest') && dg.includes('daily') },
          { name: 'weekly', label: 'Weekly QA report (Mondays)', type: 'checkbox', value: ev.includes('digest') && dg.includes('weekly') },
          { name: 'monthly', label: 'Monthly QA report (1st of the month)', type: 'checkbox', value: ev.includes('digest') && dg.includes('monthly') },
          { name: 'digestHour', label: 'Report hour (0-23)', type: 'number', value: s.digestHour ?? '9' },
          { name: 'timezone', label: 'Timezone', value: s.timezone ?? 'UTC', placeholder: 'Asia/Kolkata' },
          { name: 'test', label: 'Send a test message after saving', type: 'checkbox' },
        ],
        submitLabel: 'Save',
        onSubmit: async (v) => {
          const digests = ['daily', 'weekly', 'monthly'].filter((p) => v[p]);
          const events = ['pr', 'bug', 'run', 'device'].filter((e) => v[e]).concat(digests.length ? ['digest'] : []);
          const saved = await api(`/chat/${i.id}`, { method: 'PATCH', body: { enabled: v.enabled, events: events.join(','), runs: v.runs, digests: digests.join(','), digestHour: Number(v.digestHour), timezone: v.timezone } });
          if (v.test) await api(`/chat/${i.id}/test`, { method: 'POST' });
          return { ...saved, tested: v.test };
        },
      });
      if (out) toast(out.tested ? `Saved. Test message posted to ${out.name}.` : `Saved ${out.name}.`, 'success');
    } else if (i.kind === 'schedule') {
      const out = await modal({
        title: i.name,
        fields: [
          { name: 'enabled', label: 'Enabled', type: 'checkbox', value: i.enabled },
          { name: 'cron', label: 'Cron (UTC)', value: i.cron, required: true },
        ],
        onSubmit: (v) => api(`/integrations/${i.id}`, { method: 'PATCH', body: v }),
      });
      if (out) toast('Schedule updated', 'success');
    } else {
      await api(`/integrations/${i.id}`, { method: 'PATCH', body: { enabled: !i.enabled } });
      if (i.id === 'slack' && !i.enabled) toast('Slack alerts on. Make sure secret SLACK_WEBHOOK_URL exists.');
    }
  } catch (err) { toast(err.message, 'error'); }
  renderTriggers();
});

hydrateShell();
renderEnvs().catch((e) => toast(e.message, 'error'));
renderSecrets().catch((e) => toast(e.message, 'error'));
renderTriggers().catch((e) => toast(e.message, 'error'));
