#!/usr/bin/env node
/**
 * Enforces "PR only, no direct push" on the base branches via the GitHub API.
 *
 *   GITHUB_TOKEN=<admin token> npm run branch-protection -- --repo owner/name [--branch main] [--branch develop] [--approvals 1] [--dry-run]
 *
 * Applies: required pull request (with approvals + CODEOWNERS review + stale-review dismissal),
 * required CI checks (pr-tests.yml), up-to-date branches, linear history, no force pushes,
 * no deletions, conversation resolution, and enforcement for admins too.
 */
const args = process.argv.slice(2);
const opt = (name, def) => {
  const all = [];
  args.forEach((a, i) => { if (a === `--${name}`) all.push(args[i + 1]); });
  return all.length ? all : def;
};
const repo = opt('repo', [process.env.GITHUB_REPOSITORY])[0];
const branches = opt('branch', ['main']);
const approvals = Number(opt('approvals', ['1'])[0]);
const dryRun = args.includes('--dry-run');
const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;

if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
  console.error('Usage: GITHUB_TOKEN=... node scripts/setup-branch-protection.mjs --repo owner/name [--branch main]');
  process.exit(2);
}
if (!token && !dryRun) {
  console.error('GITHUB_TOKEN (repo admin) is required.');
  process.exit(2);
}

// Job names from .github/workflows/pr-tests.yml that must pass before merging.
const REQUIRED_CHECKS = [
  'Branch policy & scope',
  'Typecheck & spec guardrails',
  'API contract',
  'Regression chromium 1/2',
  'Regression chromium 2/2',
  'Regression firefox 1/2',
  'Regression firefox 2/2',
  'Regression webkit 1/2',
  'Regression webkit 2/2',
];

const protection = {
  required_status_checks: { strict: true, checks: REQUIRED_CHECKS.map((context) => ({ context })) },
  enforce_admins: true,
  required_pull_request_reviews: {
    required_approving_review_count: approvals,
    require_code_owner_reviews: true,
    dismiss_stale_reviews: true,
    require_last_push_approval: true,
  },
  restrictions: null,
  required_linear_history: true,
  allow_force_pushes: false,
  allow_deletions: false,
  required_conversation_resolution: true,
  block_creations: false,
};

for (const branch of branches) {
  const url = `https://api.github.com/repos/${repo}/branches/${encodeURIComponent(branch)}/protection`;
  if (dryRun) {
    console.log(`[dry-run] PUT ${url}\n${JSON.stringify(protection, null, 2)}`);
    continue;
  }
  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'content-type': 'application/json',
      'user-agent': 'testforge-branch-protection',
    },
    body: JSON.stringify(protection),
  });
  if (!res.ok) {
    console.error(`✗ ${branch}: HTTP ${res.status} ${await res.text()}`);
    process.exitCode = 1;
  } else {
    console.log(`✓ ${repo}@${branch}: PR required (${approvals} approval${approvals === 1 ? '' : 's'} + code owners), ${REQUIRED_CHECKS.length} required checks, no force push / deletion, admins included.`);
  }
}
