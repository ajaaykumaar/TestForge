/**
 * Issue trackers (Jira, GitHub Issues): pure mapping helpers, unit-tested.
 * HTTP lives in services/trackers.ts; nothing here does I/O.
 */

export type TrackerId = 'jira' | 'github-issues';
export const TRACKER_IDS: TrackerId[] = ['jira', 'github-issues'];

export interface TrackerItem {
  key: string;          // CHK-101 / GH-42
  title: string;
  type: 'epic' | 'story';
  status?: string;
  url: string;
  epic?: string;
  sprint?: string;      // raw sprint / milestone name
  description?: string; // plain text
  criteria?: string;    // acceptance criteria (plain text) when found
  assignee?: string;    // display name (Jira) / login (GitHub)
  assigneeId?: string;  // Jira accountId (Cloud) or name (Data Center); GitHub login
}

export const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{1,9}$/;
export const ISSUE_KEY_RE = /^[A-Z][A-Z0-9]{1,9}-\d{1,6}$/;
export const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
export const FIELD_RE = /^customfield_\d{3,6}$/;
export const LABEL_RE = /^[^,]{1,50}$/;

/**
 * Jira base URL: HTTPS only. Atlassian Cloud hosts are allowed; Data Center hosts must be listed in
 * TF_TRACKER_EXTRA_HOSTS, so a stored token is never sent to an arbitrary host.
 */
export function checkJiraUrl(raw: string, extraHosts = ''): string {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error('Jira URL must be an absolute https:// URL'); }
  if (u.protocol !== 'https:') throw new Error('Jira URL must use https');
  if (u.username || u.password) throw new Error('Jira URL must not contain credentials');
  const extra = extraHosts.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  const host = u.hostname.toLowerCase();
  if (!/^[a-z0-9-]+\.atlassian\.net$/.test(host) && !extra.includes(host)) {
    throw new Error(`Host ${host} is not allowed. Use https://your-site.atlassian.net, or add a Data Center host to TF_TRACKER_EXTRA_HOSTS.`);
  }
  return (u.origin + u.pathname).replace(/\/+$/, '');
}

/** Atlassian Document Format → plain text (paragraphs, lists, headings, code, tables). */
export function adfToText(node: unknown): string {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  const n = node as { type?: string; text?: string; content?: unknown[]; attrs?: Record<string, unknown> };
  const kids = (sep = '') => (n.content ?? []).map(adfToText).join(sep);
  switch (n.type) {
    case 'text': return n.text ?? '';
    case 'hardBreak': return '\n';
    case 'mention': return String(n.attrs?.text ?? '');
    case 'emoji': return String(n.attrs?.text ?? n.attrs?.shortName ?? '');
    case 'inlineCard': return String(n.attrs?.url ?? '');
    case 'paragraph': return kids() + '\n';
    case 'heading': return kids() + '\n';
    case 'codeBlock': return kids() + '\n';
    case 'blockquote': case 'panel': return kids();
    case 'bulletList': return (n.content ?? []).map((li) => '- ' + adfToText(li).trim()).join('\n') + '\n';
    case 'orderedList': return (n.content ?? []).map((li, i) => `${i + 1}. ` + adfToText(li).trim()).join('\n') + '\n';
    case 'listItem': return kids();
    case 'tableRow': return (n.content ?? []).map((c) => adfToText(c).trim()).join(' | ') + '\n';
    case 'rule': return '---\n';
    default: return kids();
  }
}

const tidy = (s: string) => s.replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

/**
 * Acceptance criteria from a story description: the section under an "Acceptance criteria" heading,
 * otherwise the Given/When/Then lines, otherwise ''.
 */
export function extractCriteria(description: string): string {
  const text = tidy(description);
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^\s*(#+\s*|\*\*|h\d\.\s*)?(acceptance criteria|ac)\b\s*:?/i.test(l));
  if (start >= 0) {
    const out: string[] = [];
    const inline = lines[start].replace(/^\s*(#+\s*|\*\*|h\d\.\s*)?(acceptance criteria|ac)\b\s*:?\**\s*/i, '').trim();
    if (inline) out.push(inline);
    for (const l of lines.slice(start + 1)) {
      if (/^\s*(#+\s+|h\d\.\s+)\S/.test(l) || /^\s*\*\*[^*]+\*\*\s*:?\s*$/.test(l)) break; // next heading
      out.push(l);
    }
    const s = tidy(out.join('\n'));
    if (s) return s.slice(0, 4000);
  }
  const gwt = lines.filter((l) => /^\s*[-*\d.]*\s*(given|when|then|and|but)\b/i.test(l));
  return gwt.length >= 2 ? tidy(gwt.join('\n')).slice(0, 4000) : '';
}

/** Jira sprint field (array of {name, state}) → active sprint, else the most recent one. */
export function jiraSprint(value: unknown): string | undefined {
  if (!Array.isArray(value) || !value.length) return undefined;
  const sprints = value.filter((s) => s && typeof s === 'object') as { name?: string; state?: string }[];
  return (sprints.find((s) => s.state === 'active') ?? sprints[sprints.length - 1])?.name;
}

/** "Sprint 24" / "CHK Sprint 24" / "2026.12" → "24" / "24" / "2026.12"; used for test/sprint-<n>/ branch names. */
export function sprintSlug(name?: string): string {
  if (!name) return 'backlog';
  const n = name.toLowerCase().match(/sprint[\s-]*([a-z0-9.]+)/)?.[1] ?? name.toLowerCase().replace(/[^a-z0-9.]+/g, '');
  return n.slice(0, 20) || 'backlog';
}

interface JiraRaw { key: string; fields: Record<string, any> }

export function jiraItem(raw: JiraRaw, base: string, opts: { sprintField?: string; criteriaField?: string } = {}): TrackerItem {
  const f = raw.fields ?? {};
  const isEpic = /^epic$/i.test(f.issuetype?.name ?? '');
  const description = tidy(typeof f.description === 'string' ? f.description : adfToText(f.description));
  const fieldCriteria = opts.criteriaField ? f[opts.criteriaField] : undefined;
  const criteria = fieldCriteria ? tidy(typeof fieldCriteria === 'string' ? fieldCriteria : adfToText(fieldCriteria)) : extractCriteria(description);
  return {
    key: raw.key,
    title: String(f.summary ?? raw.key).slice(0, 200),
    type: isEpic ? 'epic' : 'story',
    status: f.status?.name,
    url: `${base}/browse/${raw.key}`,
    epic: isEpic ? undefined : f.parent?.key,
    sprint: opts.sprintField ? jiraSprint(f[opts.sprintField]) : undefined,
    description: description.slice(0, 8000),
    criteria,
    assignee: f.assignee?.displayName ?? undefined,
    assigneeId: f.assignee?.accountId ?? f.assignee?.name ?? undefined,
  };
}

interface GhIssueRaw { number: number; title: string; body?: string | null; state: string; html_url: string; assignee?: { login?: string } | null; labels?: ({ name?: string } | string)[]; milestone?: { title?: string } | null; pull_request?: unknown }

export const labelNames = (i: GhIssueRaw) => (i.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name ?? '')).filter(Boolean);

export function githubItem(raw: GhIssueRaw, prefix: string, type: 'epic' | 'story', epicKey?: string): TrackerItem {
  const description = tidy(raw.body ?? '');
  return {
    key: `${prefix}-${raw.number}`,
    title: raw.title.slice(0, 200),
    type,
    status: raw.state,
    url: raw.html_url,
    epic: epicKey,
    sprint: raw.milestone?.title,
    description: description.slice(0, 8000),
    criteria: extractCriteria(description),
    assignee: raw.assignee?.login ?? undefined,
    assigneeId: raw.assignee?.login ?? undefined,
  };
}

/** Epic number referenced by a story: a label "epic:12" / "epic:GH-12", or "Epic: #12" in the body. */
export function githubEpicRef(raw: GhIssueRaw): number | undefined {
  for (const l of labelNames(raw)) {
    const m = l.match(/^epic[:/ ]\s*(?:[A-Z]+-)?#?(\d+)$/i);
    if (m) return Number(m[1]);
  }
  const m = (raw.body ?? '').match(/^\s*(?:part of\s+)?epic\s*:?\s*#(\d+)/im);
  return m ? Number(m[1]) : undefined;
}

// ── Bugs ────────────────────────────────────────────────────────────
export interface BugInput { title: string; markdown: string; labels: string[] }

/** Markdown-ish report → minimal ADF (headings, bullet/ordered lists, code fences, paragraphs). */
export function markdownToAdf(md: string) {
  const content: Record<string, unknown>[] = [];
  const lines = md.replace(/\r/g, '').split('\n');
  const text = (t: string) => (t ? [{ type: 'text', text: t.slice(0, 30000) }] : []);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim()) continue;
    if (l.startsWith('```')) {
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].startsWith('```'); i++) body.push(lines[i]);
      content.push({ type: 'codeBlock', content: text(body.join('\n')) });
      continue;
    }
    const h = l.match(/^(#{1,6})\s+(.*)$/);
    if (h) { content.push({ type: 'heading', attrs: { level: Math.min(h[1].length + 1, 6) }, content: text(h[2]) }); continue; }
    const list = l.match(/^\s*([-*]|\d+\.)\s+/);
    if (list) {
      const ordered = /\d/.test(list[1]);
      const items: Record<string, unknown>[] = [];
      for (; i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i]); i++) {
        items.push({ type: 'listItem', content: [{ type: 'paragraph', content: text(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, '')) }] });
      }
      i--;
      content.push({ type: ordered ? 'orderedList' : 'bulletList', content: items });
      continue;
    }
    content.push({ type: 'paragraph', content: text(l.replace(/\*\*|`/g, '')) });
  }
  return { type: 'doc', version: 1, content };
}

export function jiraBugBody(projectKey: string, issueType: string, bug: BugInput, apiVersion: '2' | '3') {
  return {
    fields: {
      project: { key: projectKey },
      issuetype: { name: issueType },
      summary: bug.title.replace(/\s+/g, ' ').slice(0, 250),
      description: apiVersion === '3' ? markdownToAdf(bug.markdown) : bug.markdown,
      labels: bug.labels.map((l) => l.replace(/\s+/g, '-')).slice(0, 10),
    },
  };
}

export function githubBugBody(bug: BugInput) {
  return { title: bug.title.slice(0, 250), body: bug.markdown.slice(0, 60000), labels: bug.labels.slice(0, 10) };
}
