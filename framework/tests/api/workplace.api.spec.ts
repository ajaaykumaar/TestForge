import { request as pwRequest, type APIRequestContext } from '@playwright/test';
import { expect, test } from '../../fixtures';
import { env } from '../../config/env';

/**
 * @api @integration Acme Workplace (enterprise module): expense workflow and its business rules.
 * Personas: employee = customer, manager = manager@testforge.dev, finance = admin.
 */
const MANAGER = { user: process.env.TF_MANAGER_USER ?? 'manager@testforge.dev', pass: process.env.TF_MANAGER_PASS ?? 'Manager#2024' };
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

async function session(baseURL: string, user: string, pass: string): Promise<APIRequestContext> {
  const ctx = await pwRequest.newContext({ baseURL });
  const r = await ctx.post('/api/auth/login', { data: { email: user, password: pass } });
  expect(r.status(), `login ${user}`).toBe(200);
  return ctx;
}

test.describe('Workplace API', { tag: ['@api', '@integration', '@destructive'] }, () => {
  let employee: APIRequestContext; let manager: APIRequestContext; let finance: APIRequestContext;

  test.beforeAll(async ({}, info) => {
    const baseURL = info.project.use.baseURL ?? env.baseURL;
    employee = await session(baseURL, env.credentials.customer.username, env.credentials.customer.password);
    manager = await session(baseURL, MANAGER.user, MANAGER.pass);
    finance = await session(baseURL, env.credentials.admin.username, env.credentials.admin.password);
  });
  test.afterAll(async () => { await Promise.all([employee, manager, finance].map((c) => c?.dispose())); });

  const claim = (over: Record<string, unknown> = {}) => ({ title: 'Client visit taxi', category: 'travel', amount: 42.5, currency: 'USD', spentOn: daysAgo(3), description: 'Taxi to the Acme Corp workshop', ...over });

  test('full workflow: submit → manager approves → finance reimburses, with audit trail', { annotation: { type: 'TC', description: 'TC-7001' } }, async () => {
    const created = await employee.post('/api/workplace/expenses', { data: { ...claim(), submit: true } });
    expect(created.status()).toBe(201);
    const c = await created.json();
    expect(c.status).toBe('submitted');

    expect((await manager.post(`/api/workplace/expenses/${c.id}/transition`, { data: { to: 'approved' } })).status()).toBe(200);
    const paid = await finance.post(`/api/workplace/expenses/${c.id}/transition`, { data: { to: 'reimbursed' } });
    expect(paid.status()).toBe(200);
    const final = await paid.json();
    expect(final.status).toBe('reimbursed');
    expect(final.audit.map((a: { action: string }) => a.action)).toEqual(['created', 'submitted', 'approved', 'reimbursed']);

    const n = await (await employee.get('/api/workplace/notifications')).json();
    expect(n.items.map((i: { text: string }) => i.text)).toEqual(expect.arrayContaining([`${c.id} was approved`, `${c.id} was reimbursed`]));
  });

  test('state machine: invalid transitions are 409, wrong role is 403', { annotation: { type: 'TC', description: 'TC-7002' } }, async () => {
    const c = await (await employee.post('/api/workplace/expenses', { data: claim() })).json();
    expect(c.status).toBe('draft');
    expect((await finance.post(`/api/workplace/expenses/${c.id}/transition`, { data: { to: 'reimbursed' } })).status()).toBe(409);
    await employee.post(`/api/workplace/expenses/${c.id}/transition`, { data: { to: 'submitted' } });
    expect((await employee.post(`/api/workplace/expenses/${c.id}/transition`, { data: { to: 'approved' } })).status()).toBe(403);
    const reject = await manager.post(`/api/workplace/expenses/${c.id}/transition`, { data: { to: 'rejected' } });
    expect(reject.status(), 'reject without a reason').toBe(422);
  });

  test('four-eyes: a manager cannot approve their own claim', { annotation: { type: 'TC', description: 'TC-7003' } }, async () => {
    const own = await (await manager.post('/api/workplace/expenses', { data: { ...claim({ title: 'Own lunch', category: 'meals', amount: 20 }), submit: true } })).json();
    const r = await manager.post(`/api/workplace/expenses/${own.id}/transition`, { data: { to: 'approved' } });
    expect(r.status()).toBe(403);
    expect((await r.json()).error).toMatch(/four-eyes/i);
  });

  test('validation: required fields, future dates, 90-day window, decimals', { annotation: { type: 'TC', description: 'TC-7004' } }, async () => {
    const bad = await employee.post('/api/workplace/expenses', { data: { title: '', category: 'snacks', amount: -5, currency: 'XYZ', spentOn: '2999-01-01', description: '' } });
    expect(bad.status()).toBe(422);
    const { fields } = await bad.json();
    expect(Object.keys(fields).sort()).toEqual(['amount', 'category', 'currency', 'description', 'spentOn', 'title']);
    expect((await employee.post('/api/workplace/expenses', { data: claim({ spentOn: daysAgo(120) }) })).status()).toBe(422);
    expect((await employee.post('/api/workplace/expenses', { data: claim({ amount: 10.555 }) })).status()).toBe(422);
    expect((await employee.post('/api/workplace/expenses', { data: claim({ spentOn: today() }) })).status()).toBe(201);
  });

  test('receipt is required above $75 USD equivalent (currency converted)', { annotation: { type: 'TC', description: 'TC-7005' } }, async () => {
    // 70 GBP ≈ $88.90 → needs a receipt; 70 USD does not.
    const gbp = await employee.post('/api/workplace/expenses', { data: { ...claim({ amount: 70, currency: 'GBP' }), submit: true } });
    expect(gbp.status()).toBe(422);
    expect((await gbp.json()).error).toMatch(/receipt is required/i);
    const usd = await employee.post('/api/workplace/expenses', { data: { ...claim({ amount: 70 }), submit: true } });
    expect(usd.status()).toBe(201);
    const withReceipt = await employee.post('/api/workplace/expenses', { data: { ...claim({ amount: 70, currency: 'GBP', receipt: { name: 'r.pdf', size: 2048, type: 'application/pdf' } }), submit: true } });
    expect(withReceipt.status()).toBe(201);
    expect((await withReceipt.json()).amountUsd).toBeCloseTo(88.9, 1);
  });

  test('optimistic locking: stale If-Match is 412, missing is 428', { annotation: { type: 'TC', description: 'TC-7006' } }, async () => {
    const c = await (await employee.post('/api/workplace/expenses', { data: claim() })).json();
    expect((await employee.patch(`/api/workplace/expenses/${c.id}`, { data: { title: 'x' } })).status()).toBe(428);
    const first = await employee.patch(`/api/workplace/expenses/${c.id}`, { data: { title: 'Edited once' }, headers: { 'If-Match': `"${c.version}"` } });
    expect(first.status()).toBe(200);
    expect(first.headers()['etag']).toBe(`"${c.version + 1}"`);
    const stale = await employee.patch(`/api/workplace/expenses/${c.id}`, { data: { title: 'Lost update' }, headers: { 'If-Match': `"${c.version}"` } });
    expect(stale.status()).toBe(412);
  });

  test('idempotency: the same Idempotency-Key never creates a duplicate', { annotation: { type: 'TC', description: 'TC-7007' } }, async () => {
    const key = `tf-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const a = await employee.post('/api/workplace/expenses', { data: claim({ title: 'Idempotent' }), headers: { 'Idempotency-Key': key } });
    const b = await employee.post('/api/workplace/expenses', { data: claim({ title: 'Idempotent' }), headers: { 'Idempotency-Key': key } });
    expect(a.status()).toBe(201);
    expect(b.status()).toBe(200);
    expect(b.headers()['idempotent-replay']).toBe('true');
    expect((await b.json()).id).toBe((await a.json()).id);
  });

  test('RBAC: employees cannot see others\' claims or bulk-approve', { annotation: { type: 'TC', description: 'TC-7008' } }, async () => {
    const own = await (await manager.post('/api/workplace/expenses', { data: claim({ title: 'Manager only' }) })).json();
    expect((await employee.get(`/api/workplace/expenses/${own.id}`)).status()).toBe(404);
    expect((await employee.post('/api/workplace/expenses/bulk', { data: { ids: [own.id], to: 'approved' } })).status()).toBe(403);
    const anon = await pwRequest.newContext({ baseURL: env.baseURL });
    expect((await anon.get('/api/workplace/expenses')).status()).toBe(401);
    await anon.dispose();
  });

  test('list: filter, sort and paginate; CSV export neutralises formulas', { annotation: { type: 'TC', description: 'TC-7009' } }, async () => {
    await employee.post('/api/workplace/expenses', { data: claim({ title: '=HYPERLINK("http://evil")', category: 'software', amount: 12 }) });
    const page1 = await (await employee.get('/api/workplace/expenses?sort=amountUsd&dir=asc&page=1')).json();
    expect(page1.items.length).toBeLessThanOrEqual(10);
    const amounts = page1.items.map((c: { amountUsd: number }) => c.amountUsd);
    expect(amounts).toEqual([...amounts].sort((x, y) => x - y));
    const sw = await (await employee.get('/api/workplace/expenses?category=software')).json();
    expect(sw.items.every((c: { category: string }) => c.category === 'software')).toBe(true);
    const csv = await employee.get('/api/workplace/expenses.csv?category=software');
    expect(csv.headers()['content-type']).toContain('text/csv');
    const body = await csv.text();
    expect(body.split('\n')[0]).toBe('id,owner,title,category,spentOn,amount,currency,amountUsd,status');
    expect(body).toContain(`"'=HYPERLINK(""http://evil"")"`);
  });

  test('leave: business days exclude weekends; overlaps are 409', { annotation: { type: 'TC', description: 'TC-7010' } }, async () => {
    // 2030-03-04 is a Monday → Monday..Sunday = 5 working days.
    expect((await (await employee.get('/api/workplace/leave/days?from=2030-03-04&to=2030-03-10')).json()).days).toBe(5);
    expect((await (await employee.get('/api/workplace/leave/days?from=2030-03-09&to=2030-03-10')).json()).days).toBe(0);
    // Re-runnable against a long-lived server: book the first free weekday from a random start
    // (earlier runs leave bookings behind, and weekends are rejected with 422).
    const start = Date.UTC(2031, 0, 1) + Math.floor(Math.random() * 2000) * 86_400_000;
    let from = '';
    let first;
    for (let i = 0; i < 60; i++) {
      from = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
      first = await employee.post('/api/workplace/leave', { data: { from, to: from, type: 'unpaid', reason: 'TC-7010' } });
      if (first.status() !== 409 && first.status() !== 422) break;
    }
    expect(first!.status()).toBe(201);
    expect((await employee.post('/api/workplace/leave', { data: { from, to: from, type: 'unpaid' } })).status()).toBe(409);
  });

  test('async report job: 202, poll until done, download', { annotation: { type: 'TC', description: 'TC-7011' } }, async () => {
    const start = await employee.post('/api/workplace/reports');
    expect(start.status()).toBe(202);
    const { id } = await start.json();
    await expect.poll(async () => (await (await employee.get(`/api/workplace/reports/${id}`)).json()).status, { timeout: 15_000 }).toBe('done');
    const file = await employee.get(`/api/workplace/reports/${id}/download`);
    expect(await file.text()).toMatch(/^Monthly expense report\nclaims=\d+\ntotalUsd=\d+\.\d{2}/);
  });

  test('rate limiting: bursts get 429 with Retry-After', { annotation: { type: 'TC', description: 'TC-7012' } }, async ({}, info) => {
    // Quotas are per session: burst from a separate session so the shared one keeps its budget.
    const burst = await session(info.project.use.baseURL ?? env.baseURL, env.credentials.customer.username, env.credentials.customer.password);
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await burst.post('/api/workplace/reports')).status());
    expect(statuses).toContain(429);
    const r = await burst.post('/api/workplace/reports');
    expect(r.status()).toBe(429);
    expect(Number(r.headers()['retry-after'])).toBeGreaterThan(0);
    expect((await employee.post('/api/workplace/reports')).status(), 'other sessions are unaffected').toBe(202);
    await burst.dispose();
  });
});
