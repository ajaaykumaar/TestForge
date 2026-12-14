import { faker } from '@faker-js/faker';
import type { TestInfo } from '@playwright/test';

/**
 * Test data factories. Every factory accepts overrides and produces data that is unique per
 * worker + retry, so parallel shards never collide on shared environments.
 */

/** Deterministic-per-test seed: reruns of the same test generate the same data (repro-friendly). */
export function seedFor(testInfo: TestInfo) {
  let h = 0;
  for (const ch of testInfo.testId + ':' + testInfo.retry) h = (h * 31 + ch.charCodeAt(0)) | 0;
  faker.seed(Math.abs(h));
}

export function uniqueSuffix(testInfo?: TestInfo) {
  const w = testInfo ? `w${testInfo.workerIndex}r${testInfo.retry}` : 'cli';
  return `${w}-${Date.now().toString(36)}-${faker.string.alphanumeric(4).toLowerCase()}`;
}

export interface UserData { email: string; password: string; name: string }
export const UserFactory = {
  build(overrides: Partial<UserData> = {}, testInfo?: TestInfo): UserData {
    const first = faker.person.firstName();
    const last = faker.person.lastName();
    return {
      name: `${first} ${last}`,
      email: `qa+${uniqueSuffix(testInfo)}@testforge.dev`,
      password: faker.internet.password({ length: 14, prefix: 'Tf#1' }),
      ...overrides,
    };
  },
};

export interface ShippingData { name: string; address: string }
export const ShippingFactory = {
  build(overrides: Partial<ShippingData> = {}): ShippingData {
    return {
      name: faker.person.fullName(),
      address: `${faker.location.streetAddress()}, ${faker.location.city()} ${faker.location.zipCode()}`,
      ...overrides,
    };
  },
};

export const ReviewFactory = {
  build(overrides: Partial<{ author: string; comment: string }> = {}) {
    return { author: faker.person.firstName(), comment: faker.lorem.sentence({ min: 6, max: 14 }), ...overrides };
  },
};

/** Canonical XSS probes. Each sets window.__xss when executed, so tests can assert non-execution. */
export const XSS_PAYLOADS = [
  `<img src=x onerror="window.__xss=1">`,
  `<script>window.__xss=1</script>`,
  `"><svg onload="window.__xss=1">`,
  `javascript:window.__xss=1`,
  `<a href="javascript:window.__xss=1">click</a>`,
] as const;

/** Promo catalogue for data-driven regression tests. */
export const PROMO_CASES = [
  { code: 'SAVE20', valid: true, pct: 20 },
  { code: 'save20', valid: true, pct: 20 },
  { code: 'EXPIRED10', valid: false, error: 'Promo expired' },
  { code: 'BOGUS', valid: false, error: 'Unknown promo code' },
] as const;
