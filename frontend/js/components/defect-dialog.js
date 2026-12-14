// "Log bug" dialog shared by the run view, manual execution and the Defects page. Prefills a bug report from a failed
// automated test (runId + testId) or a manual result (tcId), and optionally files it to Jira / GitHub Issues.
import { api, html, modal, toast } from '../lib.js';
import { pp } from '../state.js';

export const SEVERITY_OPTIONS = [['critical', 'Critical: blocks release / data loss'], ['major', 'Major: feature broken, no workaround'], ['minor', 'Minor: workaround exists'], ['trivial', 'Trivial: cosmetic']];

/** @param {{ runId?: string, testId?: string, tcId?: string, notes?: string, manualRunId?: string, environment?: string }} from */
export async function openDefectDialog(from = {}) {
  const [draft, meta] = await Promise.all([
    from.draft ? Promise.resolve(from.draft) : from.runId || from.tcId ? api(pp('/defects/draft'), { method: 'POST', body: from }) : Promise.resolve({ title: '', description: '', severity: 'minor', tcIds: [], source: { kind: 'entry' } }),
    api(pp('/defects')),
  ]);
  const ready = meta.trackers.filter((t) => t.ready);
  const r = await modal({
    title: 'Log a bug', subtitle: draft.tcIds?.length ? `Linked to ${draft.tcIds.join(', ')}` : 'Describe what is wrong, how to reproduce it, and what you expected.', wide: true,
    fields: [
      { name: 'title', label: 'Title', value: draft.title, required: true, full: true },
      { name: 'severity', label: 'Severity', type: 'select', options: SEVERITY_OPTIONS, value: draft.severity },
      { name: 'fileTo', label: 'Also file in', type: 'select', options: [['', 'TestForge only'], ...ready.map((t) => [t.id, t.name])], value: ready[0]?.id ?? '', hint: ready.length ? '' : 'Link Jira or GitHub under Settings › Integrations to file bugs there.' },
      { name: 'description', label: 'Report (markdown)', type: 'textarea', rows: 14, mono: true, value: draft.description, full: true },
    ],
    submitLabel: 'Log bug',
    onSubmit: (v) => api(pp('/defects'), { method: 'POST', body: { ...draft, ...v, fileTo: v.fileTo || undefined } }),
  });
  if (r) toast(html`Bug ${r.tracker ? html`<a href="${r.tracker.url}" target="_blank" rel="noopener">${r.tracker.key}</a>` : r.id} logged`, 'success');
  return r;
}
