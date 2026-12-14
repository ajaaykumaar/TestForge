import { OrderSchema, ProductListSchema, ProductSchema, ErrorSchema, GraphQLProductsSchema } from '../../api/schemas';
import { expect, test } from '../../fixtures';
import { ShippingFactory, UserFactory } from '../../utils/data/factories';
import type { APIResponse } from '@playwright/test';

/** Response bodies are untrusted until a schema says otherwise. */
const body = (r: APIResponse): Promise<unknown> => r.json();

/**
 * @api — REST + GraphQL contract tests on APIRequestContext (project "api": no browser).
 * Schemas live in api/schemas.ts; `toMatchSchema` reports every field that drifts.
 */
test.describe('Catalog & orders API contract', { tag: ['@api'] }, () => {
  test('GET /api/products matches the list contract within SLA', { annotation: { type: 'TC', description: 'TC-2001' } }, async ({ api }) => {
    const { response, ms } = await api.timed((ctx) => ctx.get('/api/products'));
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('application/json');
    expect(await body(response)).toMatchSchema(ProductListSchema);
    expect(ms, 'p100 latency budget').toBeLessThan(1000);
  });

  test('GET /api/products/:id returns one product; unknown id is a 404 error contract', { annotation: { type: 'TC', description: 'TC-2002' } }, async ({ api }) => {
    const ok = await api.ctx.get('/api/products/p-100');
    expect(ok.status()).toBe(200);
    expect(await body(ok)).toMatchSchema(ProductSchema);

    const missing = await api.ctx.get('/api/products/p-999');
    expect(missing.status()).toBe(404);
    expect(await body(missing)).toMatchSchema(ErrorSchema);
  });

  test('authorization: 401 anonymous, 403 wrong role', { annotation: { type: 'TC', description: 'TC-2003' } }, async ({ api, apiAs }) => {
    expect((await api.ctx.get('/api/orders')).status()).toBe(401);
    const customer = await apiAs('customer');
    expect((await customer.ctx.get('/api/admin/orders')).status()).toBe(403);
  });

  test('POST /api/orders creates an order matching OrderSchema', { tag: ['@destructive'], annotation: { type: 'TC', description: 'TC-2004' } }, async ({ api, baseURL }) => {
    const { ApiClient } = await import('../../api/ApiClient');
    const user = UserFactory.build();
    expect((await api.register(user)).status()).toBe(201);
    const buyer = await ApiClient.create(baseURL);
    try {
      await buyer.login(user.email, user.password);
      await buyer.addToCart('p-102', 2);
      const order = await buyer.placeOrder(ShippingFactory.build());
      expect(order).toMatchSchema(OrderSchema);
      expect(order.total).toBe(258);
    } finally {
      await buyer.dispose();
    }
  });

  test('POST /api/auth/register validates input', { annotation: { type: 'TC', description: 'TC-2005' } }, async ({ api }) => {
    const res = await api.register({ email: 'not-an-email', password: 'x', name: 'x' });
    expect(res.status()).toBe(422);
    expect(await body(res)).toMatchSchema(ErrorSchema);
  });

  test('GraphQL products query matches schema; invalid field returns errors', { annotation: { type: 'TC', description: 'TC-2006' } }, async ({ gql }) => {
    const ok = await gql.query('query($c: String) { products(category: $c) { id name price } }', { c: 'plans' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchSchema(GraphQLProductsSchema);
    expect((ok.body.data as { products: unknown[] }).products).toHaveLength(2);

    const bad = await gql.query('{ products { id doesNotExist } }');
    expect(bad.body.errors?.[0]?.message).toContain('doesNotExist');
  });
});
