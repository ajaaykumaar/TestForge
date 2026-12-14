# TestForge — AI test authoring contract

This file is given verbatim to any AI tool (Copilot, Cursor, Claude, ChatGPT…), either by the MCP tool
`testforge_get_authoring_guide` or with **Copy AI prompt** on the Test Cases screen. A generated spec that
follows it is accepted by the validator and runs from the UI, MCP and CI without edits.

## Output

Return exactly **one TypeScript file**: a Playwright spec. No prose, no markdown fences.

## Hard rules (the validator rejects violations)

1. Import only from the framework:
   ```ts
   import { test, expect } from '../../fixtures';
   ```
   Optional helpers: `../../utils/data/factories`, `../../utils/a11y`, `../../utils/perf`,
   `../../utils/security`, `../../api/schemas`, `../../config/env`.
   Always write them as `../../…`. The saver rewrites the depth to match the story folder it stores the file in.
2. **Never** call `page.waitForTimeout`, `setTimeout` or a sleep. Use web-first assertions
   (`await expect(locator).toBeVisible()`, `toHaveText`, `toHaveURL`, `toHaveCount`, ...).
3. No raw CSS/XPath selectors in the spec. Use page objects through the `pm` fixture. If one is missing,
   use `page.getByRole` / `getByLabel` / `getByTestId` (testIdAttribute = `data-testid`).
4. Each `test()` carries tags and a test-case id:
   ```ts
   test('title', { tag: ['@e2e', '@sprint-24', '@epic-CHK-12', '@story-CHK-101'],
                   annotation: { type: 'TC', description: 'TC-1234' } }, async ({ pm }) => { ... });
   ```
   - Type tag (one or more): `@smoke @sanity @e2e @regression @api @visual @a11y @perf @security @crossbrowser @integration @health` (`@health` specs must be read-only)
   - Traceability tags: `@sprint-<n>`, `@epic-<KEY>`, `@story-<KEY>` (required for PRs)
   - Add `@destructive` if the test creates or changes data (skipped on read-only envs).
5. No hard-coded base URLs or credentials: navigate with relative paths; credentials come from `env.credentials`.
6. Independent tests: no ordering between tests; create data with the factories (`UserFactory`, `ShippingFactory`, ...).

## Fixtures available in `async ({ ... })`

| Fixture | What it gives you |
|---|---|
| `page` | Instrumented Playwright page (console/network captured, live-streamed) |
| `pm` | `PageManager`: `pm.home`, `pm.login`, `pm.catalog`, `pm.cart`, `pm.checkout`, `pm.orders`, `pm.adminOrders`, `pm.product(id)` |
| `diagnostics` | `diagnostics.expectClean()` asserts zero console errors / page errors / failed requests |
| `actor(role)` | Isolated pre-authenticated context: `{ page, pm, context }` for `'admin'` or `'customer'` |
| `api` / `apiAs(role)` | Typed REST client (`listProducts`, `addToCart`, `placeOrder`, `ctx` = APIRequestContext) |
| `gql` | GraphQL client: `await gql.query(q, vars)` |
| `network` | `failWith(url, status)`, `delay(url, ms)`, `fulfillJson`, `abort`, `goOffline/goOnline` |

Custom matchers: `expect(json).toMatchSchema(ZodSchema)`, `expect(ms).toBeWithinBudget(budget, label)`.

## Page-object API (current)

Read the live list with the MCP tool `testforge_get_framework_context`. It returns every page and component with its public methods and `ui` locators.

## Example

```ts
import { test, expect } from '../../fixtures';

test.describe('Promo codes', { tag: ['@regression', '@sprint-24', '@epic-CHK-12', '@story-CHK-101'] }, () => {
  test('SAVE20 gives 20% off a single plan', { annotation: { type: 'TC', description: 'TC-1101' } }, async ({ pm }) => {
    await pm.catalog.open();
    await pm.catalog.addToCart('Pro Annual Plan');
    await pm.cart.open();
    await pm.cart.applyValidPromo('SAVE20');
    await pm.cart.expectTotal('$79.20');
  });
});
```

## Delivery flow

1. Save into `tests/generated/<STORY-KEY>/<name>.spec.ts` (MCP `testforge_save_spec` or UI import).
2. Validate (type-check + `playwright test --list`) and run it against an environment.
3. Raise a PR from the story branch `test/<sprint>/<epic>/<story>-<slug>`. Direct pushes are never made.
