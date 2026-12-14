/** Performance testing: result parsing (k6 CSV, JMeter JTL), percentiles, thresholds, k6 generation, agent rules. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  Histogram, apiRequests, checkScript, evaluateThresholds, generateK6, normaliseLoad, normaliseThresholds,
  parseJtl, parseK6Csv, splitCsv, starterJmx, starterK6,
} from '../src/lib/perf';
import { normaliseAgent, TEMPLATES } from '../src/lib/agent-rules';
import { requiredPermission } from '../src/lib/security';

const tmp = (name: string, text: string) => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-perf-')), name);
  fs.writeFileSync(f, text);
  return f;
};

describe('perf results', () => {
  it('splits quoted CSV fields', () => {
    assert.deepEqual(splitCsv('a,"b,c","say ""hi""",,e'), ['a', 'b,c', 'say "hi"', '', 'e']);
  });

  it('estimates percentiles within 2%', () => {
    const h = new Histogram();
    for (let i = 1; i <= 1000; i++) h.add(i);
    for (const [p, want] of [[50, 500], [95, 950], [99, 990]] as const) {
      const got = h.percentile(p);
      assert.ok(Math.abs(got - want) / want < 0.02, `p${p}: ${got} vs ${want}`);
    }
    assert.equal(h.percentile(100), 1000);
  });

  it('parses a JMeter JTL, skipping transaction parents', async () => {
    const t0 = 1_700_000_000_000;
    const rows = ['timeStamp,elapsed,label,responseCode,responseMessage,threadName,dataType,success,failureMessage,bytes'];
    for (let i = 0; i < 20; i++) rows.push(`${t0 + i * 100},${100 + i},GET /,200,OK,Users 1-1,text,true,,512`);
    rows.push(`${t0 + 2100},900,GET /cart,500,"Server Error, retry",Users 1-1,text,false,"Expected 200",10`);
    rows.push(`${t0 + 2200},5000,Checkout flow,200,"Number of samples in transaction : 3, number of failing samples : 0",Users 1-1,,true,,0`);
    const x = await parseJtl(tmp('r.jtl', rows.join('\n')));
      assert.equal(x.metrics.requests, 21);
      assert.equal(x.metrics.errors, 1);
      assert.equal(x.metrics.errorRatePct, 4.76);
      assert.equal(x.metrics.maxMs, 900);
      assert.deepEqual(x.labels.map((l) => [l.label, l.count, l.errors]), [['GET /', 20, 0], ['GET /cart', 1, 1]]);
      assert.ok(x.series.length >= 2);
  });

  it('parses k6 CSV output (http_req_duration rows only)', async () => {
    const head = 'metric_name,timestamp,metric_value,check,error,error_code,expected_response,group,method,name,proto,scenario,service,status,subproto,tls_version,url,extra_tags,metadata';
    const rows = [head];
    for (let i = 0; i < 10; i++) {
      rows.push(`http_reqs,${1700000000 + i},1.000000,,,,true,::journey,GET,GET /api/items,HTTP/1.1,journey,,200,,,http://x/api/items,,`);
      rows.push(`http_req_duration,${1700000000 + i},${50 + i}.5,,,,${i === 9 ? 'false' : 'true'},::journey,GET,GET /api/items,HTTP/1.1,journey,,${i === 9 ? 503 : 200},,,http://x/api/items,,`);
    }
    const x = await parseK6Csv(tmp('r.csv', rows.join('\n')));
    assert.equal(x.metrics.requests, 10);
    assert.equal(x.metrics.errors, 1);
    assert.equal(x.metrics.errorRatePct, 10);
    assert.equal(x.labels[0].label, 'GET /api/items');
    assert.ok(x.metrics.rps > 0 && x.metrics.durationSec >= 9);
  });

  it('checks thresholds; 0 turns p95 and throughput off', () => {
    const m = { requests: 100, errors: 2, errorRatePct: 2, rps: 40, durationSec: 2.5, avgMs: 200, minMs: 10, p50Ms: 150, p90Ms: 400, p95Ms: 500, p99Ms: 900, maxMs: 1200 };
    const c = evaluateThresholds(m, { p95Ms: 400, errorRatePct: 5, minRps: 50 });
    assert.deepEqual(c.map((x) => [x.key, x.ok]), [['p95Ms', false], ['errorRatePct', true], ['minRps', false]]);
    assert.deepEqual(evaluateThresholds(m, { p95Ms: 0, errorRatePct: 0, minRps: 0 }).map((x) => [x.key, x.ok]), [['errorRatePct', false]]);
  });

  it('clamps load and thresholds', () => {
    assert.deepEqual(normaliseLoad({ vus: 99999, durationSec: 1, rampUpSec: -5, override: 'true' as never }), { vus: 2000, durationSec: 5, rampUpSec: 0, override: true });
    assert.deepEqual(normaliseThresholds({ p95Ms: 'abc' as never, errorRatePct: 150 }), { p95Ms: 800, errorRatePct: 100, minRps: 0 });
  });
});

describe('k6 generation', () => {
  const gherkin = [
    'Given the request header "Authorization" is "Bearer ${API_TOKEN}"',
    'When I send a POST request to "/api/cart" with body:',
    '"""',
    '{ "sku": "A-1", "qty": 2 }',
    '"""',
    'Then the response status should be 201',
    'And I remember the response field "id" as "cartId"',
    'When I send a GET request to "/api/cart/<cartId>"',
    'Then the response body should contain "A-1"',
    'And I click "Checkout"',
  ];
  it('reads the API steps of a case', () => {
    const r = apiRequests(gherkin);
    assert.equal(r.length, 2);
    assert.deepEqual([r[0].method, r[0].path, r[0].status, r[0].body, r[0].remember], ['POST', '/api/cart', 201, '{ "sku": "A-1", "qty": 2 }', [['id', 'cartId']]]);
    assert.deepEqual([r[1].method, r[1].contains, r[1].headers.Authorization], ['GET', ['A-1'], 'Bearer ${API_TOKEN}']);
  });
  it('renders a k6 script with groups, checks, tags and variables', () => {
    const g = generateK6([{ id: 'WEB-TC-0007', title: 'Add to cart', gherkin }, { id: 'WEB-TC-0008', title: 'UI only', gherkin: ['When I click "Buy"'] }], 'Cart load');
    assert.equal(g.requests, 2);
    assert.deepEqual(g.skipped, ['WEB-TC-0008']);
    assert.match(g.script, /group\("WEB-TC-0007 Add to cart"/);
    assert.match(g.script, /tags: \{ name: "GET \/api\/cart\/:cartId" \}/);
    assert.match(g.script, /http\.expectedStatuses\(201\)/);
    assert.match(g.script, /vars\["cartId"\] = pick\(res, "id"\)/);
    assert.match(g.script, /\(__ENV\["API_TOKEN"\] \?\? ''\)/);
    assert.match(g.script, /\(vars\["cartId"\] \?\? "<cartId>"\)/);
    assert.equal(checkScript('k6', g.script), undefined);
  });
  it('validates uploads and ships usable starters', () => {
    assert.equal(checkScript('k6', starterK6('Smoke')), undefined);
    assert.equal(checkScript('jmeter', starterJmx('Smoke', ['/', '/shop'])), undefined);
    assert.match(checkScript('jmeter', '<xml/>')!, /Not a JMeter/);
    assert.match(checkScript('k6', 'console.log(1)')!, /export default/);
    assert.match(starterJmx('A & B', ['/x?y=1&z=2']), /testname="A &amp; B"[\s\S]*\/x\?y=1&amp;z=2/);
  });
});

describe('perf in QA agents', () => {
  const base = { name: 'Nightly', envId: '', suites: ['smoke'], browsers: ['chromium'], checks: ['gates', 'perf'] };
  const opts = { envExists: () => true, maxWorkers: 4, project: { types: ['smoke', 'api'], mobile: false }, perfExists: (id: string) => id === 'perf_0123abcd' };
  it('needs performance tests that exist in the project', () => {
    assert.throws(() => normaliseAgent(base, opts), /Pick at least one performance test/);
    assert.throws(() => normaliseAgent({ ...base, perfTests: ['perf_ffffffff'] }, opts), /Unknown performance test/);
    assert.deepEqual(normaliseAgent({ ...base, perfTests: ['perf_0123abcd', 'perf_0123abcd'] }, opts).perfTests, ['perf_0123abcd']);
    assert.equal(normaliseAgent({ ...base, checks: ['gates'], perfTests: ['perf_0123abcd'] }, opts).perfTests, undefined);
  });
  it('keeps perf out of templates', () => {
    for (const t of TEMPLATES) assert.ok(!t.checks.includes('perf'), t.id);
  });
  it('needs the QA engineer role to change or run perf tests', () => {
    assert.equal(requiredPermission('POST', '/api/projects/web/perf/tests'), 'run');
    assert.equal(requiredPermission('PUT', '/api/projects/web/perf/tests/perf_0123abcd'), 'run');
    assert.equal(requiredPermission('POST', '/api/projects/web/perf/tests/perf_0123abcd/run'), 'run');
    assert.equal(requiredPermission('POST', '/api/projects/web/perf/runs/pr_0123456789/abort'), 'run');
    assert.equal(requiredPermission('GET', '/api/projects/web/perf/runs/pr_0123456789'), 'view');
  });
});

