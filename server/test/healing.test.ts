/** Self-healing rules: failure classification, aria snapshot parsing, closest-name healing. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { categorize, ruleHeal, snapshotNames } from '../src/services/healing';

const snapshot = ['# Page snapshot', '', '```yaml', '- banner [ref=e3]:', '  - navigation "Main" [ref=e5]:', '    - link "Home" [ref=e6] [cursor=pointer]:', '    - link "Catalog" [ref=e7] [cursor=pointer]:',
  '      - /url: catalog', '    - link "Sign in" [ref=e10]:', '- main [ref=e11]:', '  - heading "TestForge Demo Shop" [level=1] [ref=e13]', '  - textbox "Search products" [ref=e20]', '  - button "Search" [ref=e21]', '  - paragraph [ref=e14]: A deliberately small store', '```'].join('\n');

describe('failure classification', () => {
  it('separates locator, assertion, timing and environment failures', () => {
    assert.equal(categorize("TimeoutError: locator.click: Timeout 10000ms exceeded.\nCall log:\n  - waiting for getByRole('link', { name: 'Katalog' })"), 'locator');
    assert.equal(categorize('Error: strict mode violation: getByText(\'Add\') resolved to 3 elements'), 'locator');
    assert.equal(categorize('Error: expect(locator).toHaveText(expected)\nExpected string: "Total $10"\nReceived string: "Total $12"'), 'assertion');
    assert.equal(categorize('page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:4100/'), 'environment');
    assert.equal(categorize('Test timeout of 60000ms exceeded.'), 'unknown');
  });
});

describe('snapshot parsing', () => {
  it('reads roles, names and plain text', () => {
    const names = snapshotNames(snapshot);
    assert.ok(names.some((n) => n.role === 'link' && n.name === 'Catalog'));
    assert.ok(names.some((n) => n.role === 'textbox' && n.name === 'Search products'));
    assert.ok(names.some((n) => n.role === 'text' && n.name.startsWith('A deliberately')));
  });
});

describe('rules healer', () => {
  const names = snapshotNames(snapshot);
  it('renamed link → closest link name', () => {
    const r = ruleHeal('When I click "Katalog"', names)!;
    assert.equal(r.after, 'When I click "Catalog"');
    assert.ok(r.confidence > 0.75);
  });
  it('renamed field → closest input label, keeps the typed value', () => {
    assert.equal(ruleHeal('When I fill "Search product" with "mug"', names)?.after, 'When I fill "Search products" with "mug"');
  });
  it('does not touch values that are on the page, URLs or placeholders', () => {
    assert.equal(ruleHeal('When I click "Catalog"', names), null);
    assert.equal(ruleHeal('Given I open the "/catalog" page', names), null);
    assert.equal(ruleHeal('When I fill "<field>" with "x"', names), null);
  });
  it('gives up when nothing is close', () => {
    assert.equal(ruleHeal('When I click "Checkout now"', names), null);
  });
});
