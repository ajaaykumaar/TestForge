import { $, $$, api, BADGE, copyText, esc, hydrateShell, modal, requires, toast } from './core.js';
import { importStoriesFlow } from './trackers.js';
import { openTestPlanFlow } from './testplans.js';

const headerSubtitle = $('main > header h1').nextElementSibling;
const headerRight = $('main > header').lastElementChild;
// The Stitch header is a fixed h-14 row sized for two badges; with the action buttons it must wrap
// to a second row on narrower screens instead of squeezing labels onto three lines.
{
  const header = $('main > header');
  header.classList.replace('h-14', 'min-h-14');
  header.classList.add('flex-wrap', 'py-gutter-sm');
  header.firstElementChild.classList.add('shrink-0');
  $('main > header h1').classList.add('whitespace-nowrap');
  headerRight.classList.add('flex-wrap', 'justify-end');
  for (const badge of headerRight.children) badge.classList.add('whitespace-nowrap');
}
const filter = $('#spec-filter');
const tree = filter.closest('section').querySelector('div.flex.flex-col.gap-gutter-xs');
const specId = $('#spec-id');
const specPath = $('#spec-path');
const specTitle = $('#spec-title');
const specTags = $('#spec-tags');
const stepsList = $('#steps-list');
const addStepBtn = $('#add-step-btn');
const runSpecLink = requires(addStepBtn.nextElementSibling, 'run');

let catalog = null;
let generated = [];
let workItems = { stories: [], sprints: {} };
let selected = null; // CatalogTest
const expanded = new Set();
let sourceRoot = '';

const btnCls = 'inline-flex items-center gap-gutter-xs px-gutter-md py-1 rounded bg-surface-container-high border border-outline-variant text-on-surface font-label text-label-md hover:bg-surface-container-highest transition-colors duration-state-change';
const primaryCls = 'inline-flex items-center gap-gutter-xs px-gutter-md py-1 rounded bg-primary text-on-primary font-label text-label-md hover:opacity-90 transition-opacity duration-state-change';
function headerButton(label, icon, cls = btnCls) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `${cls} whitespace-nowrap shrink-0`;
  b.innerHTML = `<span class="material-symbols-outlined text-[16px]" aria-hidden="true">${icon}</span><span>${esc(label)}</span>`;
  headerRight.prepend(b);
  return b;
}
const raisePrBtn = requires(headerButton('Raise PR', 'merge'), 'run');
const importStoriesBtn = requires(headerButton('Import stories', 'cloud_download'), 'run');
const branchBtn = requires(headerButton('Story branch', 'call_split'), 'run');
const promptBtn = headerButton('Copy AI prompt', 'content_copy');
const importBtn = requires(headerButton('Import AI spec', 'upload_file'), 'run');
const generateBtn = requires(headerButton('Generate with AI', 'auto_awesome', primaryCls), 'run');
const testPlanBtn = requires(headerButton('Test plan from PRD', 'description'), 'run');
testPlanBtn.title = 'Generate a test plan and test cases from a PRD, FRD or BRD';
testPlanBtn.addEventListener('click', () => {
  if (testPlanBtn.dataset.gated) return;
  openTestPlanFlow({ onGenerateSpec: (prefill) => openGenerate(prefill) }).catch((e) => toast(e.message, 'error'));
});

/** Imported stories carry acceptance criteria: fill the dialog when the story key matches one. */
function autofillFromStory(overlay) {
  const storyEl = overlay && $('[name="story"]', overlay);
  if (!storyEl) return;
  const fill = () => {
    const s = workItems.stories.find((x) => x.key === storyEl.value.trim().toUpperCase());
    if (!s) return;
    const set = (name, val) => { const el = $(`[name="${name}"]`, overlay); if (el && val && !el.dataset.touched) el.value = val; };
    set('sprint', s.sprint?.replace('sprint-', ''));
    set('epic', s.epic);
    set('criteria', s.criteria || (s.title ? `Story: ${s.title}` : ''));
  };
  $$('input,textarea', overlay).forEach((el) => el !== storyEl && el.addEventListener('input', () => { el.dataset.touched = '1'; }));
  storyEl.addEventListener('change', fill);
  fill();
}
const lastOverlay = () => $$('form[role="dialog"]').pop()?.parentElement;

importStoriesBtn.addEventListener('click', () => { if (!importStoriesBtn.dataset.gated) importStoriesFlow(reload).catch((e) => toast(e.message, 'error')); });
// ── Tree ───────────────────────────────────────────────────────────
const lastStatus = new Map(); // file → 'pass'|'fail'|'flaky'
const dot = (file) => ({ fail: 'bg-error', flaky: 'bg-warning', pass: 'bg-success' })[lastStatus.get(file)] ?? 'bg-outline';
const itemCls = (active) => active
  ? 'spec-item flex items-center justify-between pl-6 pr-gutter-sm py-1.5 rounded bg-surface-container-high text-on-surface border border-outline-variant text-left'
  : 'spec-item flex items-center justify-between pl-6 pr-gutter-sm py-1.5 rounded text-on-surface-variant hover:bg-surface-container-low hover:text-on-surface text-left';

function matches(t, q) {
  if (!q) return true;
  return q.split(/\s+/).every((term) => (t.title + ' ' + t.file + ' ' + t.tags.join(' ') + ' ' + (t.tc ?? '')).toLowerCase().includes(term));
}

function renderTree() {
  const q = filter.value.trim().toLowerCase();
  const tests = catalog.tests.filter((t) => matches(t, q));
  const byFolder = new Map();
  for (const t of tests) {
    const folder = t.file.slice(0, t.file.lastIndexOf('/') + 1);
    if (!byFolder.has(folder)) byFolder.set(folder, new Map());
    const files = byFolder.get(folder);
    if (!files.has(t.file)) files.set(t.file, []);
    files.get(t.file).push(t);
  }
  const html = [];
  // Sprint → story shortcuts (traceability).
  const sprints = Object.entries(workItems.sprints ?? {});
  if (sprints.length && !q) {
    html.push(folderRow('Sprints / stories', 'event_note'));
    for (const [sprint, epics] of sprints) {
      html.push(`<button type="button" data-filter="@${esc(sprint)}" class="${itemCls(false)}"><span class="flex items-center gap-gutter-xs truncate"><span class="w-2 h-2 rounded-full bg-secondary shrink-0"></span><span class="truncate">${esc(sprint)}</span></span><span class="tabular-nums">${Object.values(epics).flat().length}</span></button>`);
      for (const [epic, stories] of Object.entries(epics)) {
        for (const s of stories) {
          html.push(`<button type="button" data-filter="@story-${esc(s.key)}" class="${itemCls(false)} !pl-10"><span class="flex items-center gap-gutter-xs truncate"><span class="truncate">${esc(epic)} › ${esc(s.key)}${s.title ? ' · ' + esc(s.title) : ''}</span></span><span class="tabular-nums">${s.pr ? 'PR#' + s.pr.number : s.specs}</span></button>`);
        }
      }
    }
  }
  for (const [folder, files] of [...byFolder.entries()].sort()) {
    html.push(folderRow(folder, 'folder_open'));
    for (const [file, list] of files) {
      const open = expanded.has(file) || (q && list.length < 12);
      const active = selected?.file === file;
      html.push(`<button type="button" data-file="${esc(file)}" class="${itemCls(active && !open)}"><span class="flex items-center gap-gutter-xs truncate"><span class="w-2 h-2 rounded-full ${dot(file)} shrink-0"></span><span class="truncate">${esc(file.split('/').pop())}</span></span><span class="tabular-nums">${list.length}</span></button>`);
      if (open) {
        for (const t of list) {
          html.push(`<button type="button" data-test="${esc(t.id)}:${t.line}" class="${itemCls(selected?.id === t.id && selected?.line === t.line)} !pl-10 text-mono-sm"><span class="truncate">${esc(t.title)}</span><span class="tabular-nums text-on-surface-variant">${esc(t.tc ?? 'L' + t.line)}</span></button>`);
        }
      }
    }
  }
  tree.innerHTML = html.join('') || '<span class="px-gutter-sm text-on-surface-variant">No specs match. Try @smoke, @story-CHK-101 or a file name.</span>';
  headerSubtitle.textContent = `${catalog.tests.length} tests across ${catalog.files.length} spec files${q ? ` · ${tests.length} match "${filter.value.trim()}"` : ''}`;
}

const folderRow = (label, icon) => `<div class="flex items-center gap-gutter-xs px-gutter-sm py-1 mt-2 text-on-surface-variant"><span class="material-symbols-outlined text-[16px]" aria-hidden="true">${icon}</span><span>${esc(label)}</span></div>`;

tree.addEventListener('click', (e) => {
  const f = e.target.closest('[data-filter]');
  const file = e.target.closest('[data-file]');
  const test = e.target.closest('[data-test]');
  if (f) { filter.value = f.dataset.filter; renderTree(); updateRunLabel(); return; }
  if (file) {
    const key = file.dataset.file;
    if (expanded.has(key)) expanded.delete(key); else expanded.add(key);
    select(catalog.tests.find((t) => t.file === key));
  }
  if (test) {
    const [id, line] = test.dataset.test.split(':');
    select(catalog.tests.find((t) => t.id === id && String(t.line) === line));
  }
});
filter.addEventListener('input', () => { renderTree(); updateRunLabel(); });

// ── Detail pane ────────────────────────────────────────────────────
async function select(t) {
  if (!t) return;
  selected = t;
  renderTree();
  specId.textContent = t.tc ?? t.id.slice(0, 8);
  specPath.textContent = `${t.file}:${t.line}`;
  specTitle.textContent = t.titlePath.join(' › ');
  specTags.innerHTML = [...t.tags.map((tag) => ({ tag, cls: /^@(sprint|epic|story)-/.test(tag) ? BADGE.info : 'bg-surface-container-high border border-outline-variant text-on-surface-variant' })),
    ...(t.generated ? [{ tag: 'AI-generated', cls: BADGE.flaky }] : []),
    { tag: t.projects.join(' · '), cls: 'text-on-surface-variant' }]
    .map((x) => `<span class="px-1.5 py-0.5 rounded-sm ${x.cls} font-mono text-mono-sm">${esc(x.tag)}</span>`).join('');
  updateRunLabel();
  const steps = await api(`/catalog/steps?file=${encodeURIComponent(t.file)}&line=${t.line}`).catch(() => []);
  stepsList.innerHTML = steps.length ? steps.map((s, i) => `
    <div class="p-gutter-md rounded bg-surface-container-low border border-outline-variant grid grid-cols-12 gap-gutter-md items-center">
      <span class="col-span-1 font-mono text-mono-sm text-on-surface-variant tabular-nums">${String(i + 1).padStart(2, '0')}</span>
      <span class="col-span-2 font-mono text-mono-sm ${s.command === 'expect' ? 'text-primary' : s.command === 'step' ? 'text-warning' : 'text-secondary'} truncate">${esc(s.command)}</span>
      <code class="col-span-7 font-mono text-mono-sm text-on-surface truncate" title="${esc(s.target)}">${esc(s.target)}</code>
      <span class="col-span-2 text-right font-mono text-mono-sm text-on-surface-variant tabular-nums">${esc(s.meta)}</span>
    </div>`).join('')
    : '<div class="p-gutter-md rounded bg-surface-container-low border border-outline-variant font-mono text-mono-sm text-on-surface-variant">No steps parsed from source.</div>';
}

function scopeGrep() {
  const tags = filter.value.trim().split(/\s+/).filter((x) => x.startsWith('@'));
  return tags.length ? tags.map((x) => `(?=.*${x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b)`).join('') : '';
}
function updateRunLabel() {
  const label = runSpecLink.querySelector('span:last-child');
  const grep = scopeGrep();
  label.textContent = grep ? `Run ${filter.value.trim()}` : 'Run Spec';
}

runSpecLink.addEventListener('click', async (e) => {
  e.preventDefault();
  const grep = scopeGrep();
  if (!grep && !selected) return toast('Select a spec or filter by @tag first.', 'error');
  const saved = JSON.parse(localStorage.getItem('tf.runner.selection') || '{}');
  const body = grep
    ? { grep, envId: saved.envId || undefined, browsers: saved.browsers?.length ? saved.browsers : ['chromium'], workers: saved.workers ?? 4, retries: 1, label: filter.value.trim(), trigger: 'Test Cases' }
    : {
      files: [`${selected.file}:${selected.line}`], envId: saved.envId || undefined, workers: 2, retries: 0, trigger: 'Test Cases',
      projects: selected.projects.includes('api') && selected.projects.length === 1 ? ['api'] : (saved.browsers?.length ? saved.browsers : ['chromium']).filter((p) => selected.projects.includes(p)),
    };
  if (body.projects && !body.projects.length) body.projects = [selected.projects[0]];
  try {
    const run = await api('/runs/start', { method: 'POST', body });
    location.href = `../live-execution-trace/LiveExecutionTrace.html?run=${run.id}`;
  } catch (err) { toast(err.message, 'error'); }
});

// "Add Step": steps are code, so open the spec at this line in the editor (VS Code / Cursor), or copy the location.
addStepBtn.addEventListener('click', async () => {
  if (!selected) return toast('Select a test first.', 'error');
  const src = await api(`/catalog/source?file=${encodeURIComponent(selected.file)}`).catch(() => null);
  if (!src) return;
  sourceRoot = src.absolutePath.replace(/\\/g, '/');
  const out = await modal({
    title: 'Add step',
    subtitle: 'Steps live in the spec source. Open it in your editor, or ask your AI tool (with the TestForge MCP server) to add the step and re-validate.',
    fields: [{ name: 'editor', label: 'Open in', type: 'select', value: 'vscode', options: [{ value: 'vscode', label: 'VS Code' }, { value: 'cursor', label: 'Cursor' }, { value: 'copy', label: 'Copy path:line' }] }],
    submitLabel: 'Open',
  });
  if (!out) return;
  const loc = `${sourceRoot}:${selected.line}`;
  if (out.editor === 'copy') { await copyText(loc); toast('Copied ' + loc); } else location.href = `${out.editor}://file/${loc}`;
});

// ── AI: import / prompt ────────────────────────────────────────────
const typeOptions = ['smoke', 'sanity', 'e2e', 'regression', 'api', 'visual', 'a11y', 'perf', 'security', 'crossbrowser', 'integration', 'health'].map((v) => ({ value: v, label: '@' + v }));
const storyOptions = () => [{ value: '', label: '— new story key below —' }, ...workItems.stories.map((s) => ({ value: s.key, label: `${s.key}${s.title ? ' · ' + s.title : ''}` }))];

importBtn.addEventListener('click', () => {
  modal({
    title: 'Import AI-generated spec',
    subtitle: 'Paste the spec produced by any AI tool (ChatGPT, Copilot, Claude, Cursor…). It is saved to <code>tests/generated/&lt;STORY&gt;/</code>, then checked: guardrails, TypeScript and <code>playwright --list</code>.',
    wide: true,
    fields: [
      { name: 'story', label: 'Story', type: 'select', options: storyOptions(), value: workItems.stories[0]?.key ?? '' },
      { name: 'newStory', label: 'or new story key', placeholder: 'CHK-101' },
      { name: 'name', label: 'File name (kebab-case)', required: true, placeholder: 'promo-codes' },
      { name: 'source', label: 'Spec source (.spec.ts)', type: 'code', required: true, placeholder: "import { test, expect } from '../../fixtures';\n\ntest.describe('…', { tag: ['@regression', '@story-CHK-101'] }, () => { … });" },
      { name: 'file', label: 'or upload a .spec.ts file', type: 'file' },
      { name: 'overwrite', label: 'Overwrite if it exists', type: 'checkbox' },
      { name: 'runAfter', label: 'Run it on Chromium after a successful validation', type: 'checkbox', value: true },
    ],
    submitLabel: 'Save & validate',
    onSubmit: async (v, ui) => {
      const storyKey = (v.newStory || v.story).trim().toUpperCase();
      if (!storyKey) throw new Error('Choose a story or enter a new story key (e.g. CHK-101).');
      let source = v.source;
      const fileInput = ui.overlay.querySelector('input[type="file"]');
      if (fileInput?.files?.[0]) source = await fileInput.files[0].text();
      let result;
      try {
        result = await api('/generated', { method: 'POST', body: { storyKey, name: v.name, source, overwrite: v.overwrite } });
      } catch (err) {
        if (err.data?.issues) result = err.data;
        else throw err;
      }
      const lines = result.issues.map((i) => `${i.level === 'error' ? '✗' : '!'} [${i.rule}]${i.line ? ' L' + i.line : ''} ${i.message}`);
      if (!result.ok) {
        ui.setError(`Rejected: nothing was saved. Fix the spec, or paste these errors back to your AI tool:\n\n${lines.join('\n')}`);
        return false;
      }
      toast(`✓ ${result.file}: ${result.tests.length} test(s) discovered${lines.length ? `\n${lines.join('\n')}` : ''}`, 'success');
      if (v.runAfter) {
        const run = await api('/runs/start', { method: 'POST', body: { files: [result.file], browsers: ['chromium'], workers: 2, retries: 0, label: `AI spec ${result.file.split('/').pop()}`, trigger: 'AI import' } });
        location.href = `../live-execution-trace/LiveExecutionTrace.html?run=${run.id}`;
      }
      await reload();
      filter.value = `@story-${storyKey}`;
      renderTree();
      return result;
    },
  });
});

promptBtn.addEventListener('click', () => openPrompt());

/** prefill (optional): { story, type, criteria } — e.g. a requirement handed over from a generated test plan. */
async function openPrompt(prefill = null) {
  const s = prefill ? null : workItems.stories[0];
  const pending = modal({
    title: 'Copy AI prompt',
    subtitle: 'Builds a prompt with the authoring contract and the live page-object API. Paste it into any AI tool, then use Import AI spec.',
    fields: [
      { name: 'story', label: 'Story key', value: prefill?.story ?? s?.key ?? '', required: true, placeholder: 'CHK-101' },
      { name: 'sprint', label: 'Sprint', value: s?.sprint?.replace('sprint-', '') ?? '', placeholder: '24' },
      { name: 'epic', label: 'Epic key', value: s?.epic ?? '', placeholder: 'CHK-12' },
      { name: 'type', label: 'Primary test type', type: 'select', value: prefill?.type ?? 'regression', options: typeOptions },
      { name: 'criteria', label: 'Acceptance criteria / scenario', type: 'textarea', rows: 6, required: true, value: prefill?.criteria ?? '', placeholder: 'Given a cart with Pro Annual Plan, when SAVE20 is applied, then the total is $79.20…' },
    ],
    submitLabel: 'Copy prompt',
  });
  if (!prefill) autofillFromStory(lastOverlay());
  const out = await pending;
  if (!out) return;
  const { prompt } = await api(`/ai/prompt?${new URLSearchParams({ story: out.story, sprint: out.sprint, epic: out.epic, type: out.type, criteria: out.criteria })}`);
  toast((await copyText(prompt)) ? `Prompt copied (${prompt.length.toLocaleString()} chars). Paste it into your AI tool.` : 'Clipboard blocked by the browser', 'success');
}

// ── Generate with a configured AI provider (Claude, Copilot, Gemini, Grok) ──
generateBtn.addEventListener('click', () => { if (!generateBtn.dataset.gated) openGenerate(); });

async function openGenerate(prefill = null) {
  const providers = await api('/ai/providers').catch(() => []);
  const ready = providers.filter((p) => p.ready);
  if (!ready.length) {
    if (prefill) {
      toast('No AI provider is ready, so the requirement was put into an AI prompt instead. Paste it into any AI tool, then use Import AI spec.', 'info');
      return openPrompt(prefill);
    }
    return toast(`No AI provider is ready. An admin enables Claude, GitHub Copilot, Gemini or Grok under Environments & CI → Integrations and adds its API key under Secrets.\nYou can still use Copy AI prompt with any AI tool.`, 'error');
  }
  const def = ready.find((p) => p.isDefault) ?? ready[0];
  const s = prefill ? { key: prefill.story } : workItems.stories[0];
  const pending = modal({
    title: 'Generate a spec with AI',
    subtitle: 'The provider gets the authoring contract and the live page-object API. The result is validated (guardrails, tsc, playwright --list); on errors it gets up to two repair turns. Nothing is saved unless it passes.',
    fields: [
      { name: 'provider', label: 'AI provider', type: 'select', value: def.id, options: ready.map((p) => ({ value: p.id, label: `${p.name} · ${p.model}` })) },
      { name: 'story', label: 'Story key', value: s?.key ?? '', required: true, placeholder: 'CHK-101' },
      { name: 'sprint', label: 'Sprint', value: s?.sprint?.replace('sprint-', '') ?? '', placeholder: '24' },
      { name: 'epic', label: 'Epic key', value: s?.epic ?? '', placeholder: 'CHK-12' },
      { name: 'type', label: 'Primary test type', type: 'select', value: prefill?.type ?? 'regression', options: typeOptions },
      { name: 'name', label: 'File name (kebab-case)', required: true, value: prefill?.name ?? '', placeholder: 'promo-codes' },
      { name: 'criteria', label: 'Acceptance criteria / scenario', type: 'textarea', rows: 6, required: true, value: prefill?.criteria ?? '', placeholder: 'Given a cart with Pro Annual Plan, when SAVE20 is applied, then the total is $79.20…' },
      { name: 'overwrite', label: 'Replace the file if it already exists', type: 'checkbox' },
    ],
    submitLabel: 'Generate & validate',
    onSubmit: async (v, ui) => {
      const submit = $('button[type="submit"]', ui.overlay);
      submit.textContent = 'Generating… (can take a few minutes)';
      try {
        const r = await api('/ai/generate', { method: 'POST', body: v });
        if (!r.ok) {
          const errs = r.issues.filter((i) => i.level === 'error').map((i) => `• [${i.rule}]${i.line ? ` line ${i.line}` : ''} ${i.message}`).join('\n');
          ui.setError(`${r.providerName} could not produce a valid spec after ${r.attempts.length} attempt(s). Nothing was saved.\n${errs}`);
          return false;
        }
        return r;
      } finally {
        submit.textContent = 'Generate & validate';
      }
    },
  });
  if (!prefill) autofillFromStory(lastOverlay());
  const out = await pending;
  if (!out) return;
  const warn = out.issues.filter((i) => i.level === 'warning').length;
  toast(`${out.providerName} wrote ${out.file} (${out.tests.length} test(s), ${out.attempts.length} attempt(s)${warn ? `, ${warn} warning(s)` : ''}).`, 'success');
  await reload();
  filter.value = `@story-${out.file.split('/')[2]}`;
  renderTree();
}

// ── Story branches & pull requests (PR-only) ───────────────────────
branchBtn.addEventListener('click', async () => {
  const out = await modal({
    title: 'Create story branch',
    subtitle: 'Creates <code>test/sprint-&lt;n&gt;/&lt;EPIC&gt;/&lt;STORY&gt;-slug</code> from the base branch on GitHub. Specs reach the base branch only through a reviewed pull request.',
    fields: [
      { name: 'sprint', label: 'Sprint', required: true, placeholder: '24' },
      { name: 'epic', label: 'Epic key', required: true, placeholder: 'CHK-12' },
      { name: 'story', label: 'Story key', required: true, placeholder: 'CHK-101' },
      { name: 'title', label: 'Story title', placeholder: 'Promo codes at checkout' },
    ],
    submitLabel: 'Create branch',
    onSubmit: (v) => api('/workitems/branch', { method: 'POST', body: v }),
  });
  if (out) {
    toast(`Branch ${out.story.branch}${out.note ? `\n${out.note}` : ' created on GitHub'}`, out.note ? 'info' : 'success');
    await reload();
  }
});

raisePrBtn.addEventListener('click', async () => {
  if (!workItems.stories.length) return toast('Create a story branch first.', 'error');
  const current = filter.value.match(/@story-([A-Z0-9]+-\d+)/i)?.[1]?.toUpperCase();
  const out = await modal({
    title: 'Raise pull request',
    subtitle: 'Commits <code>tests/generated/&lt;STORY&gt;/*.spec.ts</code> to the story branch and opens (or updates) a PR. No direct push to the base branch.',
    fields: [
      { name: 'story', label: 'Story', type: 'select', options: storyOptions().slice(1), value: current ?? workItems.stories[0].key },
      { name: 'draft', label: 'Open as draft', type: 'checkbox' },
      { name: 'reviewers', label: 'Reviewers (GitHub usernames, comma-separated)', placeholder: 'qa-lead, dev-owner' },
    ],
    submitLabel: 'Raise PR',
    onSubmit: (v) => api(`/workitems/${v.story}/pr`, { method: 'POST', body: { draft: v.draft, reviewers: v.reviewers.split(',').map((s) => s.trim()).filter(Boolean) } }),
  });
  if (out) {
    const n = out.notification;
    const slack = n?.sent ? ' · Slack notified' : '';
    toast(`PR #${out.pr.number} ${out.pr.updated ? 'updated' : 'opened'} (${out.files.length} spec file(s))${slack}`, 'success');
    if (n?.error) toast(`PR is fine, but the Slack notification failed: ${n.error}`, 'error');
    window.open(out.pr.url, '_blank', 'noopener');
    await reload();
  }
});

// ── Load ───────────────────────────────────────────────────────────
async function reload() {
  [catalog, generated, workItems] = await Promise.all([
    api('/catalog'),
    api('/generated').catch(() => []),
    api('/workitems').catch(() => ({ stories: [], sprints: {} })),
  ]);
  const runs = await api('/runs?limit=10').catch(() => []);
  const latest = runs.find((r) => r.status !== 'running' && r.status !== 'queued');
  if (latest) {
    const st = await api(`/runs/${latest.id}/status`).catch(() => null);
    for (const t of st?.tests ?? []) {
      if (t.state !== 'done') continue;
      const prev = lastStatus.get(t.file);
      const cur = t.outcome === 'flaky' ? 'flaky' : t.status === 'passed' || t.status === 'skipped' ? 'pass' : 'fail';
      if (prev !== 'fail' && !(prev === 'flaky' && cur === 'pass')) lastStatus.set(t.file, cur);
    }
  }
  if (catalog.errors?.length) toast(`Some specs failed to load:\n${catalog.errors[0].slice(0, 400)}`, 'error');
  renderTree();
  if (!selected && catalog.tests.length) select(catalog.tests[0]);
}

hydrateShell();
headerSubtitle.textContent = 'Discovering specs…';
reload().catch((e) => toast(e.message, 'error'));
void generated;
