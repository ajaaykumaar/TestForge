import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileDefs, effectiveKinds, extractStepDefs, lintFeature, parseFeature, renderFeature, snippetFor } from '../src/lib/gherkin';
import { placeholdersAsNumbers, placeholdersAsStrings, stepCodeLint, validateFeatureText } from '../src/services/bdd';
import { normaliseProject } from '../src/services/projects';

const project = { ...normaliseProject({ name: 'Acme', key: 'ACME', platforms: ['web'], baseUrl: 'http://localhost:4100' }), id: 'default', createdAt: '', createdBy: '', updatedAt: '' };

const good = `@smoke
Feature: Cart
  @ACME-TC-0001
  Scenario: Add to cart
    Given I open the "/catalog" page
    When I click "Add to cart"
    Then I should see "1 item"
`;

describe('gherkin parsing', () => {
  it('parses scenarios, tags and step kinds', () => {
    const r = parseFeature(good);
    assert.ok(r.ok);
    assert.equal(r.feature!.scenarios[0].steps.length, 3);
    assert.deepEqual(r.feature!.scenarios[0].tags, ['@ACME-TC-0001']);
    assert.deepEqual(effectiveKinds(r.feature!.scenarios[0].steps), ['context', 'action', 'outcome']);
  });
  it('reports syntax errors with line numbers', () => {
    const r = parseFeature('Feature: X\n  Scenario: Y\n    Given a\n  nonsense line here\n');
    assert.equal(r.ok, false);
    assert.ok(r.errors[0].line);
  });
});

describe('lint rules', () => {
  const lint = (t: string) => lintFeature(parseFeature(t).feature!, { projectKey: 'ACME' });
  it('requires a Then step and a type tag', () => {
    const issues = lint('Feature: X\n  Scenario: Y\n    Given I am on the home page\n');
    assert.ok(issues.some((i) => i.rule === 'no-then'));
    assert.ok(issues.some((i) => i.rule === 'type-tag'));
  });
  it('flags secrets, hard waits and duplicate TC ids', () => {
    const issues = lint(`@smoke
Feature: X
  @ACME-TC-0001
  Scenario: A
    When I fill "password" with "hunter22"
    And I wait 5 seconds
    Then I should see "ok"
  @ACME-TC-0001
  Scenario: B
    Then I should see "ok"
`);
    for (const rule of ['hardcoded-secret', 'hard-wait', 'duplicate-tc']) assert.ok(issues.some((i) => i.rule === rule), rule);
  });
});

describe('step binding', () => {
  it('extracts string and regex definitions', () => {
    const defs = extractStepDefs(`Given('I open the {string} page', async () => {});\nThen(/^I see (\\d+) items$/, async () => {});`, 'x.ts');
    assert.equal(defs.length, 2);
    assert.equal(defs[1].regex, true);
    const m = compileDefs(defs);
    assert.equal(m.match('I open the "/cart" page').length, 1);
    assert.equal(m.match('I see 3 items').length, 1);
    assert.equal(m.match('I fly').length, 0);
  });
  it('validates the seed feature against the shared web library', () => {
    const v = validateFeatureText(project, good);
    assert.ok(v.ok, JSON.stringify(v.checks.filter((c) => c.status === 'fail')));
    assert.ok(v.feature!.scenarios[0].steps.every((s) => s.bound === 'ok'));
  });
  it('binds quoted and bare <placeholders> as strings', () => {
    const v = validateFeatureText(project, good.replace('When I click "Add to cart"', 'When I click "<button>"'));
    assert.ok(v.ok, JSON.stringify(v.checks.filter((c) => c.status === 'fail')));
  });
  it('keeps a <placeholder> inside a quoted string as part of that string', () => {
    assert.equal(placeholdersAsStrings('I send a GET request to "/api/products/<pid>"'), 'I send a GET request to "/api/products/<pid>"');
    assert.equal(placeholdersAsStrings('I click <button> then "<x>" and \'a <b>\''), 'I click "button" then "<x>" and \'a <b>\'');
    const v = validateFeatureText(project, good.replace('When I click "Add to cart"', 'When I click "Add <item> to cart"'));
    assert.ok(v.ok, JSON.stringify(v.checks.filter((c) => c.status === 'fail')));
  });
  it('binds a bare outline <placeholder> used as a number to an {int} parameter', () => {
    assert.equal(placeholdersAsNumbers('the response status should be <status> for "<x>"'), 'the response status should be 0 for "<x>"');
    const outline = [
      'Feature: Status codes', '', '  @smoke', '  Scenario Outline: The API answers <path>',
      '    When I send a GET request to "<path>"', '    Then the response status should be <status>', '',
      '    Examples:', '      | path | status |', '      | /api/health | 200 |', '      | /api/missing | 404 |', '',
    ].join('\n');
    const v = validateFeatureText(project, outline);
    assert.ok(v.feature!.scenarios[0].steps.every((s) => s.bound === 'ok'), JSON.stringify(v.feature!.scenarios[0].steps.map((s) => [s.text, s.bound])));
  });
  it('reports undefined steps with a snippet', () => {
    const v = validateFeatureText(project, good.replace('When I click "Add to cart"', 'When I teleport to "Mars"'));
    assert.equal(v.ok, false);
    const st = v.feature!.scenarios[0].steps.find((s) => s.bound === 'undefined')!;
    assert.match(st.snippet!, /When\('I teleport to \{string\}'/);
  });
});

describe('render + step code', () => {
  it('renders features that parse back identically', () => {
    const text = renderFeature({ name: 'Cart', tags: ['smoke'], scenarios: [{ name: 'Add', tags: ['@ACME-TC-0001'], steps: ['Given I am on the home page', 'Then I should see "Shop"'] }] });
    const r = parseFeature(text);
    assert.ok(r.ok);
    assert.equal(r.feature!.scenarios[0].steps[1].text, 'I should see "Shop"');
  });
  it('snippet escapes quotes and counts params', () => {
    assert.match(snippetFor({ keyword: 'Then', kind: 'outcome', text: 'I see "a" 3 times', line: 1 }), /arg1, arg2/);
  });
  it('step code must import the bdd entry point and avoid hard waits', () => {
    const issues = stepCodeLint(`import { When } from '@playwright/test';\nWhen('x', async ({ page }) => { await page.waitForTimeout(500); });`);
    assert.ok(issues.some((i) => i.rule === 'bdd-import'));
    assert.ok(issues.some((i) => i.rule === 'no-hard-wait'));
  });
});
