/**
 * GitHub integration — pull-request-only delivery.
 *
 * Guarantees enforced here (in addition to branch protection on GitHub):
 *   1. Commits are only ever created on story branches matching BRANCH_RE.
 *   2. The base branch and protected branches (main/master/develop/release/*) are never written to.
 *   3. Ref updates are fast-forward only (force: false); nothing is ever force-pushed.
 *   4. Changes reach the base branch exclusively through a pull request reviewed on GitHub.
 * Uses the REST Git Data API, so no local git checkout or git binary is needed.
 */
import { config } from '../config';
import { integrations, secrets } from './settings';
import { runStep, type CheckStep } from '../lib/checks';

export const BRANCH_RE = /^test\/sprint-[a-z0-9.]+\/[A-Z][A-Z0-9]{1,9}-\d{1,6}\/[A-Z][A-Z0-9]{1,9}-\d{1,6}(-[a-z0-9-]{1,50})?$/;
/** Project delivery branches: testforge/<project id>/<slug>. */
export const PROJECT_BRANCH_RE = /^testforge\/[a-z0-9][a-z0-9-]{0,39}\/[a-z0-9][a-z0-9-]{0,59}$/;
const PROTECTED = [/^main$/, /^master$/, /^develop$/, /^release\//, /^hotfix\//, /^gh-pages$/];

export class GitHubError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function githubSettings() {
  const s = integrations.get('github')?.settings ?? {};
  return {
    repo: s.repo || config.github.repo,
    baseBranch: s.baseBranch || config.github.baseBranch,
    specRoot: (s.specRoot || config.github.specRoot).replace(/^\/+|\/+$/g, ''),
    /** Where TestForge projects (features + step definitions) live in the repository. */
    projectsRoot: String(s.projectsRoot || 'framework/projects').replace(/^\/+|\/+$/g, ''),
    token: secrets.value('GITHUB_TOKEN'),
  };
}

export function branchName(sprint: string, epic: string, story: string, title = '') {
  const sprintSlug = 'sprint-' + String(sprint).toLowerCase().replace(/^sprint[-\s]*/, '').replace(/[^a-z0-9.]+/g, '');
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  const name = `test/${sprintSlug}/${epic.toUpperCase()}/${story.toUpperCase()}${slug ? '-' + slug : ''}`;
  if (!BRANCH_RE.test(name)) throw new GitHubError(`Invalid branch name "${name}". Sprint must be alphanumeric, epic/story keys like CHK-12.`);
  return name;
}

/** Throws unless `branch` is a story branch that is safe to commit to. */
export function assertWritable(branch: string, baseBranch: string) {
  if (branch === baseBranch || PROTECTED.some((re) => re.test(branch))) {
    throw new GitHubError(`Refusing to write to protected branch "${branch}". Changes go through a pull request only.`, 403);
  }
  if (!BRANCH_RE.test(branch) && !PROJECT_BRANCH_RE.test(branch)) {
    throw new GitHubError(`Refusing to write to "${branch}": only story branches (test/<sprint>/<EPIC>/<STORY>-slug) and project branches (testforge/<project>/<slug>) are writable.`, 403);
  }
}

class GitHubClient {
  private get s() {
    const s = githubSettings();
    if (!s.repo || !/^[\w.-]+\/[\w.-]+$/.test(s.repo)) throw new GitHubError('GitHub repository is not configured (owner/name). Set it under Settings › Jira & GitHub.');
    if (!s.token) throw new GitHubError('Secret GITHUB_TOKEN is missing. Add a fine-grained token with Contents + Pull requests (read/write).');
    return s;
  }

  private async call<T>(method: string, route: string, body?: unknown): Promise<T> {
    const { token, repo } = this.s;
    const res = await fetch(`${config.github.apiUrl}/repos/${repo}${route}`, {
      method, signal: AbortSignal.timeout(30_000),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'testforge-qa',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204) return undefined as T;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new GitHubError(`GitHub ${method} ${route} → ${res.status}: ${(data as { message?: string }).message ?? res.statusText}`, res.status === 404 ? 404 : 502);
    return data as T;
  }

  async status() {
    const s = githubSettings();
    if (!s.repo || !s.token) return { configured: false, repo: s.repo, baseBranch: s.baseBranch, specRoot: s.specRoot, hasToken: !!s.token };
    try {
      const repo = await this.call<{ full_name: string; default_branch: string; permissions?: Record<string, boolean>; html_url: string }>('GET', '');
      const base = s.baseBranch || repo.default_branch;
      let protectedBase: boolean | null = null;
      try {
        const b = await this.call<{ protected: boolean }>('GET', `/branches/${encodeURIComponent(base)}`);
        protectedBase = b.protected;
      } catch { /* insufficient permission */ }
      return { configured: true, repo: repo.full_name, url: repo.html_url, baseBranch: base, specRoot: s.specRoot, hasToken: true, canPush: !!repo.permissions?.push, protectedBase };
    } catch (e) {
      return { configured: false, repo: s.repo, baseBranch: s.baseBranch, specRoot: s.specRoot, hasToken: true, error: (e as Error).message };
    }
  }

  /** Settings › Test connection: token, repository access, base branch and projects folder (read-only). */
  async check(): Promise<CheckStep[]> {
    const s = githubSettings();
    const missing = [!s.repo || !/^[\w.-]+\/[\w.-]+$/.test(s.repo) ? 'repository missing (owner/name)' : '', !s.token ? 'secret GITHUB_TOKEN missing' : ''].filter(Boolean);
    if (missing.length) return [{ label: 'Settings', level: 'fail', detail: missing.join('; ') }];
    const steps: CheckStep[] = [];
    let base = s.baseBranch;
    if (!(await runStep(steps, `Repository ${s.repo}`, async () => {
      const r = await this.call<{ full_name: string; default_branch: string; private: boolean; permissions?: Record<string, boolean> }>('GET', '');
      base ||= r.default_branch;
      if (r.permissions && !r.permissions.push) return { level: 'fail', detail: `${r.full_name}: read only. Pull requests need Contents and Pull requests: write` };
      return { detail: `${r.full_name}${r.private ? ' (private)' : ''}${r.permissions ? ', can push' : ''}` };
    }))) return steps;
    if (!(await runStep(steps, `Base branch ${base}`, async () => {
      const b = await this.call<{ protected: boolean }>('GET', `/branches/${encodeURIComponent(base)}`);
      return { detail: b.protected ? 'exists, protected' : 'exists' };
    }))) return steps;
    await runStep(steps, `Projects folder ${s.projectsRoot}`, async () => {
      try { await this.call('GET', `/contents/${s.projectsRoot.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(base)}`); return { detail: `found on ${base}` }; } catch (e) {
        if ((e as GitHubError).status === 404) return { level: 'warn', detail: `not on ${base} yet: the first pull request creates it` };
        throw e;
      }
    });
    return steps;
  }

  async baseBranch() {
    const s = this.s;
    if (s.baseBranch) return s.baseBranch;
    return (await this.call<{ default_branch: string }>('GET', '')).default_branch;
  }

  private async refSha(branch: string): Promise<string | null> {
    try {
      const ref = await this.call<{ object: { sha: string } }>('GET', `/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`);
      return ref.object.sha;
    } catch (e) {
      if ((e as GitHubError).status === 404) return null;
      throw e;
    }
  }

  /** Creates the story branch from the tip of the base branch (no-op if it already exists). */
  async ensureBranch(branch: string) {
    const base = await this.baseBranch();
    assertWritable(branch, base);
    const existing = await this.refSha(branch);
    if (existing) return { branch, sha: existing, created: false, base };
    const baseSha = await this.refSha(base);
    if (!baseSha) throw new GitHubError(`Base branch "${base}" not found`);
    await this.call('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: baseSha });
    return { branch, sha: baseSha, created: true, base };
  }

  /** One commit containing all files, appended to the story branch (fast-forward only). */
  async commitFiles(branch: string, files: { path: string; content: string }[], message: string, root?: string) {
    const base = await this.baseBranch();
    assertWritable(branch, base);
    if (!files.length) throw new GitHubError('No files to commit');
    const specRoot = root ?? this.s.specRoot;
    for (const f of files) {
      if (!f.path.startsWith(specRoot + '/') || f.path.includes('..')) throw new GitHubError(`Refusing to write outside ${specRoot}/: ${f.path}`, 403);
    }
    const head = await this.refSha(branch);
    if (!head) throw new GitHubError(`Branch ${branch} does not exist`);
    const commit = await this.call<{ tree: { sha: string } }>('GET', `/git/commits/${head}`);
    const tree = await this.call<{ sha: string }>('POST', '/git/trees', {
      base_tree: commit.tree.sha,
      tree: files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', content: f.content })),
    });
    if (tree.sha === commit.tree.sha) return { sha: head, unchanged: true };
    const created = await this.call<{ sha: string; html_url: string }>('POST', '/git/commits', { message, tree: tree.sha, parents: [head] });
    await this.call('PATCH', `/git/refs/heads/${branch.split('/').map(encodeURIComponent).join('/')}`, { sha: created.sha, force: false });
    return { sha: created.sha, url: created.html_url, unchanged: false };
  }

  async findOpenPr(branch: string) {
    const owner = this.s.repo.split('/')[0];
    const list = await this.call<{ number: number; html_url: string; state: string; draft: boolean }[]>('GET', `/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`);
    return list[0];
  }

  async openPullRequest(input: { branch: string; title: string; body: string; labels?: string[]; draft?: boolean; reviewers?: string[] }) {
    const base = await this.baseBranch();
    assertWritable(input.branch, base);
    const existing = await this.findOpenPr(input.branch);
    const pr = existing ?? await this.call<{ number: number; html_url: string; state: string; draft: boolean }>('POST', '/pulls', {
      title: input.title, head: input.branch, base, body: input.body, draft: !!input.draft, maintainer_can_modify: true,
    });
    if (existing) await this.call('PATCH', `/pulls/${pr.number}`, { body: input.body });
    if (input.labels?.length) await this.call('POST', `/issues/${pr.number}/labels`, { labels: input.labels }).catch(() => undefined);
    if (input.reviewers?.length) await this.call('POST', `/pulls/${pr.number}/requested_reviewers`, { reviewers: input.reviewers }).catch(() => undefined);
    return { number: pr.number, url: pr.html_url, draft: pr.draft, base, updated: !!existing };
  }

  async listStoryBranches() {
    const refs = await this.call<{ ref: string; object: { sha: string } }[]>('GET', '/git/matching-refs/heads/test/');
    return refs.map((r) => r.ref.replace('refs/heads/', '')).filter((b) => BRANCH_RE.test(b));
  }
}

export const github = new GitHubClient();
