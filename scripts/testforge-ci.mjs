#!/usr/bin/env node
// TestForge CI client: start a project's QA agent (or a set of cases) for this commit, wait for the verdict,
// write JUnit XML, and exit 0 (passed), 1 (failed) or 2 (error / timeout). No dependencies; Node 18+.
//
//   TESTFORGE_URL=https://testforge.example.com TESTFORGE_TOKEN=tfp_… \
//   node scripts/testforge-ci.mjs --project shop-web --agent "PR gate" --junit testforge-junit.xml
//
// Options: --project <id> (or TESTFORGE_PROJECT)   --agent <name|id> (or TESTFORGE_AGENT)
//          --types smoke,sanity   --cases ACME-TC-0001,…   --browsers chromium,firefox   --env <environment id>
//          --junit <file>   --timeout <minutes, default 60>   --no-wait   --no-status (don't set the GitHub commit status)
// The commit, branch, PR and build URL are read from GitHub Actions, GitLab CI, Jenkins or Azure DevOps variables.

import { writeFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback; };
const list = (v) => (v ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : []);
const env = process.env;

const base = (env.TESTFORGE_URL || '').replace(/\/+$/, '');
const token = env.TESTFORGE_TOKEN;
const project = opt('project', env.TESTFORGE_PROJECT);
const agent = opt('agent', env.TESTFORGE_AGENT);
const timeoutMin = Number(opt('timeout', env.TESTFORGE_TIMEOUT_MIN || 60));
const junit = opt('junit', env.TESTFORGE_JUNIT);

function fail(msg, code = 2) { console.error(`✖ ${msg}`); process.exit(code); }
if (!base) fail('Set TESTFORGE_URL to your TestForge address.');
if (!token) fail('Set TESTFORGE_TOKEN (a personal API token tfp_… from Settings › My account, with the QA engineer role).');
if (!project) fail('Pass --project <id> or set TESTFORGE_PROJECT.');

/** Commit context from the CI system this runs in. */
function ciContext() {
  if (env.GITHUB_ACTIONS) {
    let pr;
    const m = /^refs\/pull\/(\d+)\//.exec(env.GITHUB_REF || '');
    if (m) pr = Number(m[1]);
    return { provider: 'github', repo: env.GITHUB_REPOSITORY, sha: env.TESTFORGE_SHA || env.GITHUB_SHA, ref: env.GITHUB_HEAD_REF || env.GITHUB_REF_NAME, pr, buildUrl: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` };
  }
  if (env.GITLAB_CI) return { provider: 'gitlab', sha: env.CI_COMMIT_SHA, ref: env.CI_COMMIT_REF_NAME, pr: env.CI_MERGE_REQUEST_IID ? Number(env.CI_MERGE_REQUEST_IID) : undefined, buildUrl: env.CI_PIPELINE_URL };
  if (env.JENKINS_URL) return { provider: 'jenkins', sha: env.GIT_COMMIT, ref: env.BRANCH_NAME || env.GIT_BRANCH, pr: env.CHANGE_ID ? Number(env.CHANGE_ID) : undefined, buildUrl: env.BUILD_URL };
  if (env.TF_BUILD) return { provider: 'azure', sha: env.BUILD_SOURCEVERSION, ref: env.BUILD_SOURCEBRANCHNAME, pr: env.SYSTEM_PULLREQUEST_PULLREQUESTNUMBER ? Number(env.SYSTEM_PULLREQUEST_PULLREQUESTNUMBER) : undefined, buildUrl: env.SYSTEM_COLLECTIONURI && env.BUILD_BUILDID ? `${env.SYSTEM_COLLECTIONURI}${env.SYSTEM_TEAMPROJECT}/_build/results?buildId=${env.BUILD_BUILDID}` : undefined };
  return { provider: 'other', sha: env.GIT_COMMIT, ref: env.GIT_BRANCH };
}

async function call(method, path, body, raw = false) {
  const res = await fetch(`${base}/api/projects/${encodeURIComponent(project)}${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, Accept: raw ? 'application/xml' : 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).catch((e) => fail(`TestForge is not reachable at ${base}: ${e.message}`));
  if (raw) return res.ok ? res.text() : null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) fail(`${method} ${path} → ${res.status}: ${data.error || res.statusText}`);
  return data;
}

const ctx = { ...ciContext(), reportStatus: !flag('no-status') };
const body = { agent, types: list(opt('types')), tcIds: list(opt('cases')), browsers: list(opt('browsers')), envId: opt('env'), ctx };
const job = await call('POST', '/ci/runs', body);
console.log(`▶ TestForge ${job.kind === 'agent' ? `agent "${agent}"` : 'run'} started for ${job.project} (${job.id})${job.url ? `\n  ${job.url}` : ''}`);
if (flag('no-wait')) process.exit(0);

const deadline = Date.now() + timeoutMin * 60_000;
let v = job;
let last = '';
while (!v.done) {
  if (Date.now() > deadline) fail(`Timed out after ${timeoutMin} min; the run continues in TestForge.`);
  await new Promise((r) => setTimeout(r, 10_000));
  v = await call('GET', `/ci/runs/${job.id}`);
  const line = v.counts ? `${v.status} · ${v.counts.passed} passed · ${v.counts.failed} failed · ${v.counts.running ?? 0} running` : v.status;
  if (line !== last) { console.log(`  … ${line}`); last = line; }
}

for (const s of v.steps ?? []) console.log(`  ${s.status === 'passed' ? '✓' : s.status === 'failed' ? '✗' : '·'} ${s.label}${s.detail ? `: ${s.detail}` : ''}`);
if (junit && v.runId) {
  const xml = await call('GET', `/ci/runs/${job.id}/junit.xml`, undefined, true);
  if (xml) { writeFileSync(junit, xml); console.log(`  JUnit report: ${junit}`); }
}
console.log(`${v.state === 'success' ? '✔' : '✖'} ${v.summary}`);
process.exit(v.state === 'success' ? 0 : v.state === 'failure' ? 1 : 2);
