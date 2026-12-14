/** Import epics & stories from Jira / GitHub Issues into Sprint → Epic → Story (Test Cases screen). */
import { $, $$, api, esc, modal, toast } from './core.js';

const SELECT = 'w-full rounded bg-surface-container-low border border-outline-variant px-gutter-md py-gutter-sm font-mono text-mono-sm text-on-surface';
const lastOverlay = () => $$('form[role="dialog"]').pop()?.parentElement;

export async function importStoriesFlow(onDone) {
  const trackers = await api('/trackers').catch(() => []);
  const ready = trackers.filter((t) => t.ready);
  if (!ready.length) {
    const why = trackers.map((t) => `${t.name}: ${t.problems.join(', ')}`).join('\n');
    return toast(`No issue tracker is ready. An admin connects Jira or GitHub Issues under Environments & CI → Integrations.\n${why}`, 'error');
  }

  // Step 1: tracker + epic (epics load from the tracker when the dialog opens / the tracker changes).
  const step1 = modal({
    title: 'Import stories',
    subtitle: 'Pick a tracker and an epic. Its stories, with acceptance criteria, become work items you can generate tests for, branch and raise PRs from.',
    fields: [{ name: 'tracker', label: 'Tracker', type: 'select', value: ready[0].id, options: ready.map((t) => ({ value: t.id, label: t.name })) }],
    extra: `<label class="flex flex-col gap-gutter-xs"><span class="font-label text-label-md text-on-surface-variant">Epic</span><select data-epic class="${SELECT}"></select></label>`,
    submitLabel: 'Show stories',
    onSubmit: (v, ui) => {
      const epic = $('[data-epic]', ui.overlay).value;
      if (!epic) throw new Error('Choose an epic');
      return { tracker: v.tracker, epic };
    },
  });
  const o1 = lastOverlay();
  const trackerSel = $('[name="tracker"]', o1);
  const epicSel = $('[data-epic]', o1);
  const loadEpics = async () => {
    epicSel.innerHTML = '<option value="">Loading epics…</option>';
    try {
      const epics = await api(`/trackers/${encodeURIComponent(trackerSel.value)}/epics`);
      epicSel.innerHTML = epics.length
        ? epics.map((e) => `<option value="${esc(e.key)}">${esc(e.key)} · ${esc(e.title)}${e.status ? ` (${esc(e.status)})` : ''}</option>`).join('')
        : '<option value="">No open epics found</option>';
    } catch (e) { epicSel.innerHTML = `<option value="">${esc(e.message)}</option>`; }
  };
  trackerSel.addEventListener('change', loadEpics);
  loadEpics();
  const pick = await step1;
  if (!pick) return;

  // Step 2: choose stories.
  let stories;
  try { stories = await api(`/trackers/${encodeURIComponent(pick.tracker)}/epics/${encodeURIComponent(pick.epic)}/stories`); }
  catch (e) { return toast(`Could not load stories: ${e.message}`, 'error'); }
  if (!stories.length) return toast(`${pick.epic} has no stories to import.`, 'info');
  const rows = stories.map((s) => `
    <label class="flex items-start gap-gutter-sm p-gutter-sm rounded bg-surface-container-low border border-outline-variant">
      <input type="checkbox" data-story value="${esc(s.key)}" checked class="mt-1 rounded border-outline bg-surface-container text-primary focus:ring-primary">
      <span class="flex flex-col gap-gutter-xs min-w-0">
        <span class="font-label text-label-lg text-on-surface">${esc(s.key)} · ${esc(s.title)}</span>
        <span class="font-mono text-mono-sm text-on-surface-variant">${esc(s.status ?? '')}${s.sprint ? ` · ${esc(s.sprint)}` : ''} · ${s.criteria ? 'acceptance criteria found' : 'no acceptance criteria'}</span>
      </span>
    </label>`).join('');
  const out = await modal({
    title: `Import stories from ${pick.epic}`,
    subtitle: 'Stories keep their tracker link. Sprint comes from the tracker (Jira sprint / GitHub milestone) unless you override it.',
    wide: true,
    fields: [
      { name: 'sprint', label: 'Sprint override (optional)', placeholder: '24' },
      { name: 'createBranches', label: 'Also create story branches on GitHub now', type: 'checkbox' },
    ],
    extra: `<div class="flex flex-col gap-gutter-sm max-h-96 overflow-y-auto">${rows}</div>`,
    submitLabel: 'Import',
    onSubmit: (v, ui) => {
      const keys = $$('[data-story]', ui.overlay).filter((c) => c.checked).map((c) => c.value);
      if (!keys.length) throw new Error('Select at least one story');
      return api(`/trackers/${encodeURIComponent(pick.tracker)}/import`, { method: 'POST', body: { epic: pick.epic, stories: keys, sprint: v.sprint || undefined, createBranches: v.createBranches } });
    },
  });
  if (!out) return;
  const errs = out.results.filter((r) => r.error);
  toast(`Imported ${out.imported} stor${out.imported === 1 ? 'y' : 'ies'} from ${pick.epic}${errs.length ? `\n${errs.map((r) => `${r.key}: ${r.error}`).join('\n')}` : ''}`, errs.length ? 'info' : 'success');
  await onDone?.();
}
