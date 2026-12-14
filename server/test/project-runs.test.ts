/** Cucumber execution: run arguments, result mapping back to test cases, project delivery branches. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildArgs, type RunRec } from '../src/services/runs';
import { assertWritable, PROJECT_BRANCH_RE } from '../src/services/github';
import { projectRunRequest, tcResults } from '../src/api/project-runs';
import { normaliseProject, type Project } from '../src/services/projects';

const web = { ...normaliseProject({ name: 'Shop', key: 'SHOP', platforms: ['web'], baseUrl: 'https://shop.test' }), id: 'shop', createdAt: '', createdBy: '', updatedAt: '' } as Project;
const android = { ...normaliseProject({ name: 'App', key: 'APP', platforms: ['android'] }), id: 'app', createdAt: '', createdBy: '', updatedAt: '' } as Project;

describe('BDD run arguments', () => {
  it('uses the BDD config, never the api project, and filters by type / case / draft', () => {
    const { args, projects } = buildArgs({ bdd: { project: 'shop', platform: 'web' }, types: ['smoke', 'story'], tcIds: ['SHOP-TC-0001', 'bad id'], approvedOnly: true }, false);
    assert.deepEqual(args.slice(0, 2), ['-c', 'playwright.bdd.config.ts']);
    assert.deepEqual(projects, ['chromium']);
    const grep = args[args.indexOf('--grep') + 1];
    assert.match(grep, /@smoke\|@story/);
    assert.match(grep, /SHOP-TC-0001/);
    assert.doesNotMatch(grep, /bad id/);
    assert.match(args[args.indexOf('--grep-invert') + 1], /@draft/);
  });
  it('keeps classic spec runs unchanged', () => {
    const { args, projects } = buildArgs({}, false);
    assert.ok(!args.includes('-c'));
    assert.ok(projects.includes('api'));
  });
});

describe('project run requests', () => {
  it('web: project URL as target unless an environment is chosen', () => {
    const r = projectRunRequest(web, { browsers: ['firefox'] }, 'qa');
    assert.equal(r.targetUrl, 'https://shop.test');
    assert.deepEqual(r.bdd, { project: 'shop', platform: 'web' });
    assert.deepEqual(r.browsers, ['firefox']);
    assert.equal(r.approvedOnly, true);
    assert.equal(projectRunRequest(web, { envId: 'staging' }, 'qa').targetUrl, undefined);
  });
  it('mobile: needs a build and at least one device', () => {
    assert.throws(() => projectRunRequest(android, { buildId: 'b1' }, 'qa'), /device/);
    assert.throws(() => projectRunRequest(android, { targets: ['avd-1'] }, 'qa'), /build/);
    const r = projectRunRequest(android, { targets: ['avd-1'], buildId: 'b1' }, 'qa');
    assert.deepEqual(r.app, { buildId: 'b1', targets: ['avd-1'] });
    assert.equal(r.bdd?.platform, 'mobile');
  });
});

describe('run results → test cases', () => {
  it('maps @KEY-TC tags and keeps the worst outcome across browsers', () => {
    const t = (id: string, tags: string[], status: string, outcome?: string) => [id, { id, tags, status, outcome, state: 'done' }];
    const run = { tests: Object.fromEntries([
      t('a', ['@SHOP-TC-0001', '@smoke'], 'passed', 'expected'),
      t('b', ['@SHOP-TC-0001'], 'failed', 'unexpected'),
      t('c', ['@SHOP-TC-0002'], 'passed', 'flaky'),
      t('d', ['@smoke'], 'passed'),
    ]) } as unknown as Pick<RunRec, 'tests'>;
    assert.deepEqual(tcResults(run), [{ tcId: 'SHOP-TC-0001', status: 'failed' }, { tcId: 'SHOP-TC-0002', status: 'flaky' }]);
  });
});

describe('project delivery branches', () => {
  it('allows testforge/<project>/<slug> and still refuses protected branches', () => {
    assert.ok(PROJECT_BRANCH_RE.test('testforge/shop/update-2026-12-14'));
    assert.doesNotThrow(() => assertWritable('testforge/shop/update', 'main'));
    assert.throws(() => assertWritable('main', 'main'), /protected/);
    assert.throws(() => assertWritable('testforge/../main', 'main'), /only story branches/);
    assert.throws(() => assertWritable('feature/x', 'main'), /only story branches/);
  });
});
