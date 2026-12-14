/**
 * Sprint → Epic → Story registry. Each story owns a test branch and a folder of generated specs;
 * "Raise PR" commits that folder to the story branch and opens/updates the pull request.
 */
import { config } from '../config';
import { JsonStore } from '../lib/json-store';
import { notifyPullRequest } from './notify';
import { notifyPrToChat, setPrSource } from './chat';
import { getCatalog } from './catalog';
import { STORY_KEY_RE, storyFiles, validateStory } from './generated';
import { branchName, github, githubSettings } from './github';
import { runs } from './runs';
import { sprintSlug, type TrackerId, type TrackerItem } from '../lib/trackers';

export interface Story {
  key: string; epic: string; sprint: string; title: string; branch: string;
  remoteBranch: boolean; pr?: { number: number; url: string; draft: boolean };
  lastCommit?: string; createdAt: string; updatedAt: string;
  /** Imported from Jira / GitHub Issues. */
  source?: { tracker: TrackerId; url: string; status?: string; importedAt: string };
  description?: string; criteria?: string;
  prRaisedAt?: string;
  /** TestForge project the story was imported into. */
  project?: string;
  /** Tracker assignee (display name) and its id for write-back. */
  assignee?: string; assigneeId?: string;
  /** TestForge assignment (Admin › Assignments): the QA who owns testing this story, and when it is due. */
  owner?: string; ownerId?: string; dueAt?: string; assignedBy?: string; assignedAt?: string;
}

const store = new JsonStore<{ stories: Story[] }>('workitems.json', () => ({ stories: [] }));

export const workItems = {
  list: () => store.get().stories,
  get: (key: string) => store.get().stories.find((s) => s.key === key.toUpperCase()),

  /** Sets (or clears, with owner null) who tests the story and its due date. */
  assign(key: string, a: { owner: string | null; ownerId?: string; dueAt?: string | null; by: string; assignee?: string; assigneeId?: string }) {
    let out: Story | undefined;
    store.update((d) => {
      const st = d.stories.find((x) => x.key === key.toUpperCase());
      if (!st) throw new Error(`Story ${key} is not imported`);
      if (a.owner) Object.assign(st, { owner: a.owner, ownerId: a.ownerId, assignedBy: a.by, assignedAt: new Date().toISOString() });
      else { delete st.owner; delete st.ownerId; delete st.assignedBy; delete st.assignedAt; }
      if (a.dueAt !== undefined) { if (a.dueAt) st.dueAt = a.dueAt; else delete st.dueAt; }
      if (a.assignee !== undefined) { st.assignee = a.assignee; st.assigneeId = a.assigneeId; }
      st.updatedAt = new Date().toISOString();
      out = { ...st };
    });
    return out!;
  },

  /** Summary tree for the UI/MCP: registered stories merged with tags discovered in specs. */
  async tree() {
    const catalog = await getCatalog();
    const stories = new Map<string, { key: string; epic?: string; sprint?: string; title?: string; branch?: string; pr?: Story['pr']; source?: Story['source']; criteria?: string; specs: number; generated: number }>();
    for (const s of store.get().stories) stories.set(s.key, { key: s.key, epic: s.epic, sprint: s.sprint, title: s.title, branch: s.branch, pr: s.pr, source: s.source, criteria: s.criteria, specs: 0, generated: storyFiles(s.key).length });
    for (const t of catalog.tests) {
      if (!t.story) continue;
      const s = stories.get(t.story) ?? { key: t.story, epic: t.epic, sprint: t.sprint, specs: 0, generated: 0 };
      s.specs++;
      stories.set(t.story, s);
    }
    const sprints: Record<string, Record<string, unknown[]>> = {};
    for (const s of stories.values()) {
      const sp = s.sprint ?? 'unscheduled';
      const ep = s.epic ?? 'no-epic';
      ((sprints[sp] ??= {})[ep] ??= []).push(s);
    }
    return { sprints, stories: [...stories.values()] };
  },

  /** Registers the story and creates its branch on GitHub from the base branch (if GitHub is configured). */
  async createBranch(input: { sprint: string; epic: string; story: string; title?: string }) {
    const key = input.story.toUpperCase();
    const epic = input.epic.toUpperCase();
    if (!STORY_KEY_RE.test(key) || !STORY_KEY_RE.test(epic)) throw new Error('Epic and story keys must look like CHK-12');
    const branch = branchName(input.sprint, epic, key, input.title);
    const gh = githubSettings();
    let remoteBranch = false;
    let note: string | undefined;
    if (gh.repo && gh.token) {
      await github.ensureBranch(branch);
      remoteBranch = true;
    } else note = 'GitHub not configured: branch registered locally and will be created when you raise the PR.';

    const now = new Date().toISOString();
    store.update((d) => {
      const existing = d.stories.find((s) => s.key === key);
      if (existing) Object.assign(existing, { epic, sprint: branch.split('/')[1], title: input.title ?? existing.title, branch, remoteBranch: remoteBranch || existing.remoteBranch, updatedAt: now });
      else d.stories.push({ key, epic, sprint: branch.split('/')[1], title: input.title ?? key, branch, remoteBranch, createdAt: now, updatedAt: now });
    });
    return { story: workItems.get(key)!, note };
  },

  /** Upserts stories imported from a tracker. Branches are only created on GitHub when asked (and configured). */
  async importStories(items: TrackerItem[], opts: { tracker: TrackerId; createBranches: boolean; project?: string }) {
    const gh = githubSettings();
    const now = new Date().toISOString();
    const out: { key: string; branch: string; created: boolean; remoteBranch: boolean; error?: string }[] = [];
    for (const it of items) {
      if (!STORY_KEY_RE.test(it.key) || !it.epic || !STORY_KEY_RE.test(it.epic)) { out.push({ key: it.key, branch: '', created: false, remoteBranch: false, error: 'key does not look like ABC-123' }); continue; }
      const branch = branchName(sprintSlug(it.sprint), it.epic, it.key, it.title);
      let remoteBranch = false;
      let error: string | undefined;
      if (opts.createBranches && gh.repo && gh.token) {
        try { await github.ensureBranch(branch); remoteBranch = true; } catch (e) { error = (e as Error).message; }
      }
      let created = false;
      store.update((d) => {
        const existing = d.stories.find((s) => s.key === it.key);
        const source = { tracker: opts.tracker, url: it.url, status: it.status, importedAt: now };
        if (existing) {
          Object.assign(existing, { title: it.title, epic: it.epic!, description: it.description, criteria: it.criteria, source, updatedAt: now, assignee: it.assignee, assigneeId: it.assigneeId, ...(opts.project ? { project: opts.project } : {}) });
          // Keep an existing branch (and its PR); only fill in a branch for stories that never had one pushed.
          if (!existing.remoteBranch && !existing.pr) { existing.branch = branch; existing.sprint = branch.split('/')[1]; }
          existing.remoteBranch ||= remoteBranch;
        } else {
          created = true;
          d.stories.push({ key: it.key, epic: it.epic!, sprint: branch.split('/')[1], title: it.title, branch, remoteBranch, source, description: it.description, criteria: it.criteria, createdAt: now, updatedAt: now, project: opts.project, assignee: it.assignee, assigneeId: it.assigneeId });
        }
      });
      out.push({ key: it.key, branch: workItems.get(it.key)!.branch, created, remoteBranch, error });
    }
    return { imported: out.filter((o) => !o.error || o.branch).length, results: out };
  },

  /** Commits the story's generated specs to its branch and opens (or updates) a PR. Never pushes to the base branch. */
  async raisePullRequest(key: string, opts: { draft?: boolean; reviewers?: string[]; raisedBy?: string } = {}) {
    const story = workItems.get(key);
    if (!story) throw new Error(`Story ${key} is not registered. Create its branch first.`);
    const files = storyFiles(story.key);
    if (!files.length) throw new Error(`No generated specs in tests/generated/${story.key}/`);
    const failing = (await validateStory(story.key)).filter((r) => !r.ok);
    if (failing.length) {
      throw new Error(`Validation gate failed. Fix before raising a PR:\n${failing.map((r) => `${r.file}: ${r.issues.filter((i) => i.level === 'error').map((i) => i.message).join('; ')}`).join('\n')}`);
    }

    const { specRoot } = githubSettings();
    await github.ensureBranch(story.branch);
    const commit = await github.commitFiles(
      story.branch,
      files.map((f) => ({ path: `${specRoot}/${f.rel.replace(/^tests\/generated\//, '')}`, content: f.content })),
      `test(${story.key}): add/update ${files.length} AI-generated spec(s)\n\nSprint: ${story.sprint}\nEpic: ${story.epic}\nStory: ${story.key}`,
    );

    const lastRun = runs.latest((r) => !!r.request.grep?.includes(story.key) || (r.request.files ?? []).some((f) => f.includes(`/${story.key}/`)));
    const runLine = lastRun
      ? `**Last TestForge run:** \`${lastRun.id}\` — ${lastRun.status.toUpperCase()} (${lastRun.counts.passed} passed, ${lastRun.counts.failed} failed, ${lastRun.counts.flaky} flaky) on ${lastRun.env.name}`
      : '**Last TestForge run:** none yet. Run the story from the UI before requesting review.';
    const body = [
      `## ${story.key}: ${story.title}`,
      '',
      `| Sprint | Epic | Story |`, `|---|---|---|`, `| ${story.sprint} | ${story.epic} | ${story.key} |`,
      '',
      runLine,
      ...(opts.raisedBy ? ['', `**Raised by:** ${opts.raisedBy} (via TestForge)`] : []),
      '',
      '### Specs',
      ...files.map((f) => `- \`${specRoot}/${f.rel.replace(/^tests\/generated\//, '')}\``),
      '',
      '### Reviewer checklist',
      '- [ ] Assertions verify behaviour, not implementation details',
      '- [ ] Uses page objects / fixtures; no hard waits; no hard-coded URLs or secrets',
      '- [ ] Tags: type + `@sprint-*` `@epic-*` `@story-*`; `@destructive` where data is mutated',
      '- [ ] CI checks green (PR Tests workflow runs this story\'s specs)',
      '',
      '_Generated with AI and delivered by TestForge QA (pull request only; no direct pushes)._',
    ].join('\n');

    const pr = await github.openPullRequest({
      branch: story.branch,
      title: `test(${story.key}): ${story.title}`,
      body,
      labels: ['ai-generated-tests', story.sprint, `epic:${story.epic}`, `story:${story.key}`],
      draft: opts.draft,
      reviewers: opts.reviewers,
    });
    store.update((d) => {
      const s = d.stories.find((x) => x.key === story.key)!;
      s.pr = { number: pr.number, url: pr.url, draft: pr.draft };
      s.remoteBranch = true;
      s.lastCommit = commit.sha;
      s.updatedAt = new Date().toISOString();
    });

    const { repo } = githubSettings();
    const notification = await notifyPullRequest({
      repo,
      base: pr.base,
      story: { key: story.key, title: story.title, sprint: story.sprint, epic: story.epic, branch: story.branch },
      pr: { number: pr.number, url: pr.url, draft: pr.draft, updated: pr.updated },
      files: files.map((f) => `${specRoot}/${f.rel.replace(/^tests\/generated\//, '')}`),
      commitSha: commit.sha,
      reviewers: opts.reviewers,
      raisedBy: opts.raisedBy,
      lastRun: lastRun ? { id: lastRun.id, status: lastRun.status, passed: lastRun.counts.passed, failed: lastRun.counts.failed, flaky: lastRun.counts.flaky, envName: lastRun.env.name } : null,
      publicUrl: config.publicUrl,
    });
    if (notification.error) console.warn(`[slack] PR #${pr.number}: ${notification.error}`);
    const chat = await notifyPrToChat({ repo, number: pr.number, url: pr.url, updated: pr.updated, draft: pr.draft, story: { key: story.key, title: story.title, sprint: story.sprint, epic: story.epic }, files: files.length, raisedBy: opts.raisedBy, lastRun: lastRun ? { status: lastRun.status, passed: lastRun.counts.passed, failed: lastRun.counts.failed, flaky: lastRun.counts.flaky } : null }).catch(() => []);
    store.update((d) => { const s = d.stories.find((x) => x.key === story.key)!; s.prRaisedAt = new Date().toISOString(); });
    return { pr, commit, files: files.map((f) => f.rel), notification, chat };
  },
};

setPrSource((ts) => {
  const s = store.get().stories.filter((x) => x.prRaisedAt && Date.parse(x.prRaisedAt) >= ts);
  return { opened: s.length, stories: s.map((x) => x.key) };
});
