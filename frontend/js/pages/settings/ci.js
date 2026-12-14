// CI / CD: run this project's QA agent (or cases) from any pipeline for each commit or pull request, with the
// verdict as a GitHub commit status and PR comment, and JUnit XML for the pipeline's test tab.
import { $, api, html, icon, render, badge, fmtAgo, copy, toast, empty } from '../../lib.js';
import { state, pp } from '../../state.js';

const SYSTEMS = [
  ['github', 'GitHub Actions'], ['gitlab', 'GitLab CI'], ['jenkins', 'Jenkins'], ['azure', 'Azure DevOps'], ['curl', 'Any CI (curl)'],
];

function snippet(sys, pid, agent) {
  const a = agent ? ` --agent "${agent}"` : ' --types smoke';
  const node = `node scripts/testforge-ci.mjs --project ${pid}${a} --junit testforge-junit.xml`;
  switch (sys) {
    case 'github': return `# .github/workflows/testforge-gate.yml ships with TestForge. In the repository settings add:
#   secrets   TESTFORGE_URL, TESTFORGE_TOKEN
#   variables TESTFORGE_PROJECT=${pid}${agent ? `, TESTFORGE_AGENT=${agent}` : ''}
# Or add a step to an existing workflow:
- name: TestForge
  env:
    TESTFORGE_URL: \${{ secrets.TESTFORGE_URL }}
    TESTFORGE_TOKEN: \${{ secrets.TESTFORGE_TOKEN }}
    TESTFORGE_SHA: \${{ github.event.pull_request.head.sha || github.sha }}
  run: ${node}`;
    case 'gitlab': return `# .gitlab-ci.yml  (CI/CD variables: TESTFORGE_URL, TESTFORGE_TOKEN masked)
testforge:
  image: node:22-alpine
  stage: test
  script:
    - ${node}
  artifacts:
    when: always
    reports:
      junit: testforge-junit.xml
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH`;
    case 'jenkins': return `// Jenkinsfile  (credentials: "testforge-token" secret text)
stage('TestForge') {
  environment {
    TESTFORGE_URL   = 'https://testforge.example.com'
    TESTFORGE_TOKEN = credentials('testforge-token')
  }
  steps { sh '${node}' }
  post { always { junit allowEmptyResults: true, testResults: 'testforge-junit.xml' } }
}`;
    case 'azure': return `# azure-pipelines.yml  (pipeline variables: TESTFORGE_URL, TESTFORGE_TOKEN as secret)
- script: ${node}
  displayName: TestForge
  env:
    TESTFORGE_URL: $(TESTFORGE_URL)
    TESTFORGE_TOKEN: $(TESTFORGE_TOKEN)
- task: PublishTestResults@2
  condition: always()
  inputs:
    testResultsFiles: testforge-junit.xml`;
    default: return `# Start (returns the job id), then poll until "done": true
curl -s -X POST "$TESTFORGE_URL/api/projects/${pid}/ci/runs" \\
  -H "Authorization: Bearer $TESTFORGE_TOKEN" -H "Content-Type: application/json" \\
  -d '{${agent ? `"agent":"${agent}"` : '"types":["smoke"]'},"ctx":{"sha":"'$GIT_COMMIT'","ref":"'$GIT_BRANCH'"}}'
curl -s "$TESTFORGE_URL/api/projects/${pid}/ci/runs/<job id>" -H "Authorization: Bearer $TESTFORGE_TOKEN"
curl -s "$TESTFORGE_URL/api/projects/${pid}/ci/runs/<job id>/junit.xml" -H "Authorization: Bearer $TESTFORGE_TOKEN" -o testforge-junit.xml`;
  }
}

export default async function ciTab(el) {
  const p = state.project;
  const [agentsData, jobs] = await Promise.all([api(pp('/agents')).catch(() => ({ agents: [] })), api(pp('/ci/runs')).catch(() => [])]);
  const agents = agentsData.agents.filter((a) => a.enabled);
  let sys = 'github';
  let agent = agents[0]?.name ?? '';

  render(el, html`<div class="grid" style="grid-template-columns:1.3fr 1fr;gap:12px;max-width:1400px;align-items:start">
    <section class="card"><div class="card-head">${icon('integration_instructions', 'sm')}<span class="h-sm grow">Run TestForge from your pipeline</span></div>
      <div class="card-body col gap-md">
        <p class="muted body-sm" style="margin:0">The pipeline starts an agent of <b>${p.name}</b> for the commit, waits for its quality gates and fails the build when they fail. On GitHub, TestForge also sets a <span class="mono-sm">TestForge / ${p.name}</span> commit status and comments the verdict on the PR. Every system gets a JUnit report for its test tab.</p>
        <div class="grid g2">
          <div class="field"><label>Agent</label><select class="select" data-agent><option value="">No agent: approved smoke cases</option>${agents.map((a) => html`<option value="${a.name}" ${a.name === agent ? 'selected' : ''}>${a.name}</option>`)}</select><span class="hint">Create agents under <a href="#/agents">QA agents</a>.</span></div>
          <div class="field"><label>Token</label><a class="btn" href="#/settings/account">${icon('key', 'sm')} Create a personal API token</a><span class="hint">Use a QA engineer account; store it as a CI secret.</span></div>
        </div>
        <div class="seg" data-sys>${SYSTEMS.map(([v, l]) => html`<button type="button" data-v="${v}" aria-pressed="${v === sys}">${l}</button>`)}</div>
        <div style="position:relative"><pre class="term" data-code style="margin:0;padding-top:44px;white-space:pre;overflow:auto;max-height:360px"></pre>
          <button class="btn sm" data-copy style="position:absolute;top:8px;right:8px">${icon('content_copy', 'sm')} Copy</button></div>
        <p class="muted body-sm" style="margin:0">The client script is <span class="mono-sm">scripts/testforge-ci.mjs</span> in the TestForge repository (no dependencies, Node 18+). Copy it into your app's repository, or download it from your TestForge server's repository. Exit codes: 0 passed, 1 failed, 2 error or timeout.</p>
      </div></section>
    <section class="card"><div class="card-head">${icon('history', 'sm')}<span class="h-sm grow">Recent pipeline runs</span></div>
      <div class="card-body flush">${jobs.length ? html`<div class="list">${jobs.map((j) => html`<a class="list-item" href="${j.runId ? `#/runs/${j.runId}` : '#/agents'}">
        ${badge(j.state, j.state === 'success' ? 'pass' : j.state === 'pending' ? 'running' : 'fail')}
        <span class="grow col" style="gap:0"><span class="body-sm truncate">${j.ctx.pr ? `PR #${j.ctx.pr}` : j.ctx.ref ?? 'pipeline'}${j.ctx.sha ? html` · <span class="mono-sm">${j.ctx.sha.slice(0, 7)}</span>` : ''}</span><span class="muted label-sm truncate">${j.ctx.provider} · ${j.summary}</span></span>
        <span class="muted label-sm">${fmtAgo(j.createdAt)}</span></a>`)}</div>` : empty('integration_instructions', 'No pipeline runs yet', 'They appear here once a pipeline calls TestForge.')}</div></section>
  </div>`);

  const draw = () => { $('[data-code]', el).textContent = snippet(sys, p.id, agent); };
  draw();
  $('[data-sys]', el).addEventListener('click', (e) => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    sys = b.dataset.v;
    el.querySelectorAll('[data-sys] button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    draw();
  });
  $('[data-agent]', el).addEventListener('change', (e) => { agent = e.target.value; draw(); });
  $('[data-copy]', el).addEventListener('click', async () => { await copy($('[data-code]', el).textContent); toast('Copied', 'success'); });
}
