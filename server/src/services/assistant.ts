/**
 * In-app QA assistant (the chat panel). Answers with the current project's live state as context and may propose
 * actions (navigate, run, generate, heal, log a bug). Actions are returned to the UI as structured data; nothing is
 * executed until the person confirms, and the UI then calls the normal, permission-checked endpoints.
 */
import { chatWith } from './ai';
import type { ChatTurn } from '../lib/ai-providers';
import { runs } from './runs';
import { testCases } from './testcases';
import { defects } from './defects';
import { healing } from './healing';
import { bdd } from './bdd';
import type { Project } from './projects';

export type AssistantAction =
  | { type: 'navigate'; path: string; label?: string }
  | { type: 'run'; tcIds?: string[]; types?: string[]; label?: string }
  | { type: 'generate'; text: string; types?: string[]; label?: string }
  | { type: 'heal'; runId: string; testId: string; label?: string }
  | { type: 'log-bug'; runId: string; testId: string; label?: string };

const PATH_RE = /^\/[a-z0-9/_-]{1,80}(\?[\w=&.,-]{0,120})?$/i;
const TC_RE = /^[A-Z][A-Z0-9]*-TC-\d+$/;

export function parseActions(text: string): { text: string; actions: AssistantAction[] } {
  const actions: AssistantAction[] = [];
  const clean = text.replace(/```tf-action\s*([\s\S]*?)```/g, (_m, body: string) => {
    try {
      const a = JSON.parse(body.trim());
      const label = typeof a.label === 'string' ? a.label.slice(0, 80) : undefined;
      if (a.type === 'navigate' && typeof a.path === 'string' && PATH_RE.test(a.path)) actions.push({ type: 'navigate', path: a.path, label });
      else if (a.type === 'run') actions.push({ type: 'run', tcIds: (Array.isArray(a.tcIds) ? a.tcIds : []).map(String).filter((x: string) => TC_RE.test(x)).slice(0, 200), types: (Array.isArray(a.types) ? a.types : []).map(String).filter((x: string) => /^[a-z0-9-]{2,30}$/.test(x)).slice(0, 10), label });
      else if (a.type === 'generate' && typeof a.text === 'string' && a.text.trim()) actions.push({ type: 'generate', text: a.text.slice(0, 4000), types: (Array.isArray(a.types) ? a.types : []).map(String).filter((x: string) => /^[a-z0-9-]{2,30}$/.test(x)).slice(0, 10), label });
      else if ((a.type === 'heal' || a.type === 'log-bug') && typeof a.runId === 'string' && /^run_[a-f0-9]{6}$/.test(a.runId) && typeof a.testId === 'string' && a.testId.length < 200) actions.push({ type: a.type, runId: a.runId, testId: a.testId, label });
    } catch { /* ignore malformed blocks */ }
    return '';
  });
  return { text: clean.trim(), actions: actions.slice(0, 5) };
}

function contextOf(p: Project, page?: string) {
  const cases = testCases.list(p.id);
  const recent = runs.list(8, p.id).map((r) => ({
    id: r.id, label: r.label, status: r.status, when: new Date(r.createdAt).toISOString(), counts: r.counts,
    failed: Object.values(r.tests).filter((t) => t.state === 'done' && t.status !== 'passed' && t.status !== 'skipped' && t.outcome !== 'flaky').slice(0, 8)
      .map((t) => ({ testId: t.id, title: t.title, tc: t.tags.find((g) => /-TC-\d+$/i.test(g)), error: t.attempts.at(-1)?.errors[0]?.message?.split('\n')[0]?.slice(0, 160) })),
  }));
  return {
    project: { id: p.id, name: p.name, key: p.key, platforms: p.platforms, tool: p.tool, bdd: p.bdd, baseUrl: p.baseUrl, testTypes: p.testTypes },
    page: page ?? null,
    testCases: { ...testCases.summary(p.id), sample: cases.slice(0, 40).map((c) => ({ id: c.id, title: c.title, type: c.type, status: c.status, story: c.storyKey, last: c.lastRun?.status ?? c.lastManual?.result })) },
    recentRuns: recent,
    healingCandidates: healing.candidates(p.id).slice(0, 10),
    openDefects: defects.list(p.id).filter((d) => !['closed', 'resolved'].includes(d.status)).slice(0, 10).map((d) => ({ id: d.id, title: d.title, severity: d.severity, status: d.status, tracker: d.tracker?.key })),
    stepLibrary: bdd.catalogue(p).length,
  };
}

const SYSTEM = (p: Project) => [
  `You are the QA assistant inside TestForge, a test management and automation platform. The user is working on project "${p.name}" (${p.platforms.join('/')}, ${p.tool}, Cucumber BDD).`,
  'Answer like a senior QA engineer: concise, specific, grounded in the JSON context you are given (test cases, recent runs, failures, defects). Say plainly when the context does not contain the answer.',
  'Write Gherkin in Given/When/Then with quoted parameters when asked for scenarios. Prefer business language over UI mechanics.',
  'You can propose actions for the user to confirm. Put each in its own fenced block with the language tf-action and a JSON body, e.g.',
  '```tf-action\n{"type":"run","tcIds":["ACME-TC-0001"],"label":"Rerun the failed checkout case"}\n```',
  'Allowed actions: navigate {path} (app routes such as /runs, /defects, /healing, /repository, /web/execute, /reports); run {tcIds?, types?}; generate {text, types?} (AI test-case generation for an area); heal {runId, testId}; log-bug {runId, testId}.',
  'Use ids exactly as they appear in the context. Never claim an action already happened: the user confirms it in the UI.',
].join('\n');

export async function assistantReply(p: Project, input: { messages: ChatTurn[]; provider?: string; page?: string }) {
  const msgs = (input.messages ?? []).filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim()).slice(-16)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 8000) }));
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') throw new Error('Send a message');
  const ctx = JSON.stringify(contextOf(p, input.page));
  const turns: ChatTurn[] = msgs.map((m, i) => (i === msgs.length - 1 ? { ...m, content: `Context (live project state):\n${ctx}\n\nUser: ${m.content}` } : m));
  const out = await chatWith(input.provider || undefined, SYSTEM(p), turns);
  const parsed = parseActions(out.text);
  return { ...parsed, provider: out.provider, providerName: out.providerName, model: out.model, usage: out.usage };
}
