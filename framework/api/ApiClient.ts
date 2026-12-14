import { expect, request as pwRequest, type APIRequestContext, type APIResponse } from '@playwright/test';
import { env } from '../config/env';
import { assertSchema, CartSchema, OrderSchema, ProductListSchema, ProductSchema, UserSchema } from './schemas';

export interface TimedResponse { response: APIResponse; ms: number }

/**
 * Thin, typed REST client over Playwright's APIRequestContext.
 * Each instance owns its own cookie jar, so one client == one authenticated actor.
 */
export class ApiClient {
  private constructor(readonly ctx: APIRequestContext) {}

  static async create(baseURL = env.baseURL, storageState?: string): Promise<ApiClient> {
    return new ApiClient(await pwRequest.newContext({ baseURL, storageState, extraHTTPHeaders: { Accept: 'application/json' } }));
  }

  static wrap(ctx: APIRequestContext) {
    return new ApiClient(ctx);
  }

  async dispose() {
    await this.ctx.dispose();
  }

  /** Sends a request and measures wall-clock latency (used by SLA assertions). */
  async timed(fn: (ctx: APIRequestContext) => Promise<APIResponse>): Promise<TimedResponse> {
    const t0 = performance.now();
    const response = await fn(this.ctx);
    return { response, ms: Math.round(performance.now() - t0) };
  }

  async login(email: string, password: string) {
    const res = await this.ctx.post('/api/auth/login', { data: { email, password } });
    expect(res.status(), `login as ${email}`).toBe(200);
    return assertSchema(UserSchema, await res.json(), 'POST /api/auth/login');
  }

  async register(user: { email: string; password: string; name: string }) {
    return this.ctx.post('/api/auth/register', { data: user });
  }

  async listProducts(category?: string) {
    const res = await this.ctx.get('/api/products', { params: category ? { category } : undefined });
    expect(res.ok()).toBeTruthy();
    return assertSchema(ProductListSchema, await res.json(), 'GET /api/products');
  }

  async getProduct(id: string) {
    const res = await this.ctx.get(`/api/products/${encodeURIComponent(id)}`);
    expect(res.ok()).toBeTruthy();
    return assertSchema(ProductSchema, await res.json(), `GET /api/products/${id}`);
  }

  async addToCart(productId: string, qty = 1) {
    const res = await this.ctx.post('/api/cart/items', { data: { productId, qty } });
    expect(res.status(), `add ${productId} to cart`).toBe(201);
    return assertSchema(CartSchema, await res.json(), 'POST /api/cart/items');
  }

  async applyPromo(code: string) {
    return this.ctx.post('/api/cart/promo', { data: { code } });
  }

  async placeOrder(shipping: { name: string; address: string }) {
    const res = await this.ctx.post('/api/orders', { data: { shipping } });
    expect(res.status(), 'POST /api/orders').toBe(201);
    return assertSchema(OrderSchema, await res.json(), 'POST /api/orders');
  }

  async setOrderStatus(orderId: string, status: 'placed' | 'shipped' | 'cancelled') {
    return this.ctx.patch(`/api/admin/orders/${encodeURIComponent(orderId)}`, { data: { status } });
  }
}
