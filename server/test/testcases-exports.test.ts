import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normaliseCase, scenarioTags, type TestCase } from '../src/services/testcases';
import { postmanCollection, casesCsv, featuresFor, defaultTarget } from '../src/services/exporters';
import { scaffold, EXPORT_TARGETS, type ExportTarget } from '../src/lib/export-templates';
import { normaliseProject } from '../src/services/projects';
import { parseFeature } from '../src/lib/gherkin';

const p = { ...normaliseProject({ name: 'Shop', key: 'SHOP', platforms: ['web'], baseUrl: 'https://shop.test' }), id: 'shop', createdAt: '', createdBy: '', updatedAt: '' };
const tc = (o: Partial<TestCase>): TestCase => ({ ...normaliseCase({ title: 'Health check', type: 'api', ...o }, p), id: 'SHOP-TC-0001', projectId: 'shop', createdBy: 'x', createdAt: '', updatedAt: '', version: 1, ...o } as TestCase);

describe('test case rules', () => {
  it('requires a title and valid Gherkin keywords', () => {
    assert.throws(() => normaliseCase({ title: 'x' }, p), /title/);
    assert.throws(() => normaliseCase({ title: 'Valid title', gherkin: ['Click the button'] }, p), /Given\/When\/Then/);
  });
  it('infers automation from Gherkin and keeps platforms inside the project', () => {
    const c = normaliseCase({ title: 'Valid title', gherkin: ['Given I am on the home page'], platforms: ['web', 'ios'] }, p);
    assert.equal(c.automation, 'automated');
    assert.deepEqual(c.platforms, ['web']);
  });
  it('tags scenarios with id, type, story, priority and draft', () => {
    const tags = scenarioTags(tc({ storyKey: 'SHOP-12', priority: 'High', status: 'draft', type: 'smoke' }));
    for (const t of ['@SHOP-TC-0001', '@smoke', '@story-SHOP-12', '@priority-high', '@draft']) assert.ok(tags.includes(t), t);
  });
});

describe('exports', () => {
  const api = tc({ gherkin: ['Given the request header "Authorization" is "Bearer ${API_TOKEN}"', 'When I send a POST request to "/api/orders" with body:', '"""', '{ "sku": "<sku>" }', '"""', 'Then the response status should be 201', 'And the response field "order.status" should equal "created"'] });
  it('turns API scenarios into a Postman v2.1 collection with tests', () => {
    const col = postmanCollection(p, [api, tc({ gherkin: ['Given I am on the home page', 'Then I should see "Shop"'] })]);
    assert.equal(col.item.length, 1);
    const req = col.item[0].item[0];
    assert.equal(req.request.method, 'POST');
    assert.equal(req.request.url.raw, '{{baseUrl}}/api/orders');
    assert.match(req.request.body.raw, /\{\{sku\}\}/);
    assert.equal(req.request.header[0].value, 'Bearer {{API_TOKEN}}');
    assert.equal(req.event[0].script.exec.length, 2);
  });
  it('renders parseable feature files and CSV with a BOM', () => {
    const [f] = featuresFor([api]);
    assert.ok(parseFeature(f.text).ok);
    assert.ok(casesCsv([api]).startsWith('﻿'));
  });
  it('builds a scaffold for every target and picks the project default', () => {
    for (const t of Object.keys(EXPORT_TARGETS) as ExportTarget[]) {
      const s = scaffold(t, { name: 'Shop', slug: 'shop', baseUrl: 'https://shop.test' });
      assert.ok(s.files['README.md'] && s.featuresDir, t);
    }
    assert.equal(defaultTarget({ ...p, tool: 'selenium', language: 'java' }), 'selenium-java');
    assert.equal(defaultTarget({ ...p, platforms: ['android'], tool: 'appium', language: 'typescript' }), 'appium-ts');
  });
});
