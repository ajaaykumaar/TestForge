import { expect as baseExpect, mergeTests } from '@playwright/test';
import type { ZodType } from 'zod';
import { test as apiTest } from './api.fixture';
import { test as authTest } from './auth.fixture';
import { test as networkTest } from './network.fixture';
import { test as observabilityTest } from './observability.fixture';
import { test as pagesTest } from './pages.fixture';

/**
 * The one `test` every spec imports. Fixtures available:
 *   page (instrumented) · diagnostics · pm · actor(role) · api · apiAs(role) · gql · network
 */
/** Structural schema type (any zod schema) — keeps Playwright's matcher typing simple. */
type SchemaLike = { safeParse(value: unknown): { success: boolean } };

export const test = mergeTests(observabilityTest, pagesTest, authTest, apiTest, networkTest);

export const expect = baseExpect.extend({
  /** expect(json).toMatchSchema(OrderSchema): zod contract assertion with a per-field diff. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  toMatchSchema(received: any, schema: SchemaLike) {
    const result = (schema as ZodType).safeParse(received);
    const issues = result.success ? [] : result.error.issues.map((i) => `  • ${i.path.join('.') || '(root)'}: ${i.message}`);
    return {
      pass: result.success,
      name: 'toMatchSchema',
      message: () => result.success
        ? 'expected value NOT to match schema, but it did'
        : `expected value to match schema:\n${issues.join('\n')}\n\nReceived: ${JSON.stringify(received, null, 2).slice(0, 2000)}`,
    };
  },

  /** expect(ms).toBeWithinBudget(budget, 'LCP'): numeric budget check with a readable label. */
  toBeWithinBudget(received: number | null, budget: number, label = 'metric') {
    const pass = received !== null && received <= budget;
    return {
      pass,
      name: 'toBeWithinBudget',
      message: () => `${label}: ${received ?? 'n/a'} ${pass ? 'is within' : 'exceeds'} budget ${budget}`,
    };
  },
});

export type { Actor, ActorFactory } from './auth.fixture';
export type { Diagnostics } from './observability.fixture';
export type { NetworkMocker } from './network.fixture';
