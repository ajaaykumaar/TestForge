/** OWASP ZAP baseline plans and reports, Newman collection checks and reports, and their permissions. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { htmlText, normaliseZapOptions, parseZapReport, riskCounts, zapFails, zapPlan, severityOfRisk, alertMarkdown } from '../src/lib/zap';
import { checkCollection, parseNewmanReport, variablesUsed, requestMarkdown } from '../src/lib/newman';
import { requiredPermission } from '../src/lib/security';

const base = new URL('https://shop.example.com');

describe('ZAP baseline', () => {
  it('keeps seeds on the scanned site and clamps limits', () => {
    const o = normaliseZapOptions({ spiderMinutes: 999, maxDepth: 0, seeds: ['/cart', 'https://shop.example.com/help'], failOn: 'high' }, base);
    assert.deepEqual(o, { spiderMinutes: 60, maxDepth: 1, seeds: ['https://shop.example.com/cart', 'https://shop.example.com/help'], failOn: 'high' });
    assert.throws(() => normaliseZapOptions({ seeds: ['https://evil.example.net/'] }, base), /not on https:\/\/shop\.example\.com/);
    assert.equal(normaliseZapOptions({ failOn: 'whatever' as never }, base).failOn, 'medium');
  });

  it('writes a passive-only plan; read-only targets get no form submission', () => {
    const plan = zapPlan('https://shop.example.com', normaliseZapOptions({ seeds: ['/cart'] }, base), 'C:\\out dir', true);
    assert.match(plan, /urls: \["https:\/\/shop\.example\.com", "https:\/\/shop\.example\.com\/cart"\]/);
    assert.match(plan, /includePaths: \["https:\/\/shop\\\\.example\\\\.com\.\*"\]/);
    assert.match(plan, /processForm: false\n\s+postForm: false/);
    assert.match(plan, /reportDir: "C:\\\\out dir"/);
    assert.doesNotMatch(plan, /activeScan/);
    assert.match(zapPlan('https://shop.example.com', normaliseZapOptions({}, base), '/o'), /processForm: true/);
  });

  it('parses the traditional-json report, drops false positives and sorts by risk', () => {
    const report = { site: [{ '@name': 'https://shop.example.com', alerts: [
      { pluginid: '10021', alertRef: '10021', alert: 'X-Content-Type-Options Header Missing', riskcode: '1', confidence: '2', desc: '<p>The header is missing.</p>', solution: '<p>Set it&amp;go.</p>', reference: '<p>https://owasp.org/x</p><p>https://example.com/y</p>', cweid: '693', wascid: '15', count: '4', instances: [{ uri: 'https://shop.example.com/', method: 'GET', param: 'x-content-type-options', evidence: '' }] },
      { pluginid: '40012', alertRef: '40012-1', alert: 'Cross Site Scripting (Reflected)', riskcode: '3', confidence: '3', desc: '<p>XSS</p>', solution: '', reference: '', cweid: '79', wascid: '8', count: '1', instances: [] },
      { pluginid: '10096', alertRef: '10096', alert: 'Timestamp Disclosure', riskcode: '0', confidence: '0', desc: '', solution: '', reference: '', cweid: '-1', count: '1', instances: [] },
    ] }] };
    const alerts = parseZapReport(report);
    assert.deepEqual(alerts.map((a) => [a.ref, a.risk]), [['40012-1', 'high'], ['10021', 'low']]);
    assert.equal(alerts[1].solution, 'Set it&go.');
    assert.deepEqual(alerts[1].references, ['https://owasp.org/x', 'https://example.com/y']);
    assert.equal(alerts[1].cwe, 693);
    assert.deepEqual(riskCounts(alerts), { high: 1, medium: 0, low: 1, info: 0 });
    assert.equal(zapFails(alerts, 'high'), true);
    assert.equal(zapFails([alerts[1]], 'medium'), false);
    assert.equal(zapFails(alerts, 'none'), false);
    assert.equal(severityOfRisk('high'), 'critical');
    assert.match(alertMarkdown(alerts[1], 'https://shop.example.com', 'sec_1'), /CWE-693[\s\S]*GET https:\/\/shop\.example\.com\/ \(param `x-content-type-options`\)/);
  });

  it('turns ZAP HTML into text', () => {
    assert.equal(htmlText('<p>a &lt;b&gt;</p><p>c</p>'), 'a <b>\n\nc');
  });
});

describe('Newman', () => {
  it('accepts v2.x collections with requests only', () => {
    const ok = JSON.stringify({ info: { name: 'Shop', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [{ name: 'f', item: [{ name: 'r', request: { method: 'GET', url: '{{baseUrl}}/x' } }] }] });
    assert.deepEqual(checkCollection(ok), { name: 'Shop', requests: 1 });
    assert.throws(() => checkCollection('nope'), /Not JSON/);
    assert.throws(() => checkCollection('{"info":{"name":"a","schema":"https://schema.getpostman.com/json/collection/v1.0.0/collection.json"},"item":[]}'), /v2\.0 and v2\.1/);
    assert.throws(() => checkCollection('{"info":{"name":"a"},"item":[{"name":"empty folder","item":[]}]}'), /no requests/);
    assert.deepEqual([...variablesUsed('{{baseUrl}}/a?k={{ API_KEY }}&x={{baseUrl}}')], ['baseUrl', 'API_KEY']);
  });

  it('parses the JSON reporter export with folders, assertions and request errors', () => {
    const json = {
      collection: { item: [{ name: 'Catalog', item: [{ id: 'a', name: 'List' }, { id: 'b', name: 'Missing' }] }, { id: 'c', name: 'Down' }] },
      run: {
        stats: { requests: { total: 3, failed: 1 }, assertions: { total: 2, failed: 1 } },
        timings: { started: 1000, completed: 1600 },
        executions: [
          { item: { id: 'a', name: 'List' }, request: { method: 'GET', url: { protocol: 'http', host: ['localhost'], port: '4100', path: ['api', 'products'] } }, response: { code: 200, status: 'OK', responseTime: 40 }, assertions: [{ assertion: 'status 200' }] },
          { item: { id: 'b', name: 'Missing' }, request: { method: 'GET', url: { raw: 'http://localhost:4100/api/products/nope' } }, response: { code: 404, status: 'Not Found', responseTime: 20 }, assertions: [{ assertion: 'status 200', error: { message: 'expected 200 but got 404' } }, { assertion: 'skipped one', skipped: true }] },
          { item: { id: 'c', name: 'Down' }, request: { method: 'POST', url: { raw: 'http://down.invalid/' } }, requestError: { code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND down.invalid' }, assertions: [] },
        ],
      },
    };
    const r = parseNewmanReport(json);
    assert.deepEqual(r.stats, { requests: 3, failedRequests: 1, assertions: 2, failedAssertions: 1, avgMs: 30, durationMs: 600 });
    assert.deepEqual(r.requests.map((q) => [q.folder, q.name, q.url, q.failed]), [
      ['Catalog', 'List', 'http://localhost:4100/api/products', false],
      ['Catalog', 'Missing', 'http://localhost:4100/api/products/nope', true],
      ['', 'Down', 'http://down.invalid/', true],
    ]);
    assert.equal(r.requests[1].assertions.length, 1);
    assert.match(requestMarkdown(r.requests[2], 'Shop', 'http://x', 'cr_1'), /Request error:\*\* getaddrinfo ENOTFOUND/);
  });
});

describe('scan and collection permissions', () => {
  it('needs the QA engineer role to start, abort and file', () => {
    for (const [m, p] of [
      ['POST', '/api/projects/web/security/scans'], ['POST', '/api/projects/web/security/scans/sec_0123456789/abort'],
      ['POST', '/api/projects/web/security/scans/sec_0123456789/alerts/10021/defect'],
      ['POST', '/api/projects/web/collections'], ['POST', '/api/projects/web/collections/col_01234567/run'],
      ['POST', '/api/projects/web/collections/runs/cr_0123456789/requests/3/defect'], ['PUT', '/api/projects/web/collections/col_01234567'],
    ] as const) assert.equal(requiredPermission(m, p), 'run', `${m} ${p}`);
    assert.equal(requiredPermission('GET', '/api/projects/web/security/scans/sec_0123456789'), 'view');
  });
});
