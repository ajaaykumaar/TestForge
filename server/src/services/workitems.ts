/**
 * Sprint → Epic → Story registry. Each story owns a test branch and a folder of generated specs;
 * "Raise PR" commits that folder to the story branch and opens/updates the pull request.
 */
import { config } from '../config';
import { JsonStore } from '../lib/json-store';
import { notifyPullRequest } from './notify';
import { getCatalog } from './catalog';
import { STORY_KEY_RE, storyFiles, validateStory } from './generated';
import { branchName, github, githubSettings } from './github';
import { runs } from './runs';

export interface Story {
  key: string; epic: string; sprint: string; title: string; branch: string;
  remoteBranch: boolean; pr?: { number: number; url: string; draft: boolean };
  lastCommit?: string; createdAt: string; updatedAt: string;
}

const store = new JsonStore<{ stories: Story[] }>('workitems.json', () => ({ stories: [] }));

export const workItems = {
  list: () => store.get().stories,
  get: (key: string) => store.get().stories.find((s) => s.key === key.toUpperCase()),

  /** Summary tree for the UI/MCP: registered stories merged with tags discovered in specs. */
  async tree() {
    const catalog = await getCatalog();
    const stories = new Map<string, { key: string; epic?: string; sprint?: string; title?: string; branch?: string; pr?: Story['pr']; specs: number; generated: number }>();
    for (const s of store.get().stories) stories.set(s.key, { key: s.key, epic: s.epic, sprint: s.sprint, title: s.title, branch: s.branch, pr: s.pr, specs: 0, generated: storyFiles(s.key).length });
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
    return { pr, commit, files: files.map((f) => f.rel), notification };
  },
};
