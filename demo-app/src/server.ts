/**
 * TestForge demo target app. Small but realistic surface for the sample specs:
 * session auth with two roles, catalog, cart + promo, checkout, admin order
 * fulfilment, REST + GraphQL APIs, CSP/security headers and a review form for XSS checks.
 * /workplace adds an enterprise app (Acme Workplace): see src/workplace/routes.ts.
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import { buildSchema, graphql } from 'graphql';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PROMOS, addUser, carts, createSession, findUserById, getCart, newCart, nextOrderId, orders,
  priceCart, products, reviews, seedUsers, sessions, users, type Order, type User,
} from './store.js';
import * as v from './views.js';
import { workplace } from './workplace/routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.DEMO_PORT ?? 4100);
const app = express();
seedUsers();

app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));

// ── Security headers ──────────────────────────────────────────────────
app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

app.use('/static', express.static(path.join(__dirname, '..', 'static'), { maxAge: 0 }));

// ── Session helpers ───────────────────────────────────────────────────
function parseCookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
const isHttps = (req: Request) => req.secure || req.headers['x-forwarded-proto'] === 'https';
function setCookie(req: Request, res: Response, name: string, value: string, maxAgeSec: number) {
  // Secure is only meaningful (and only accepted by every engine) over HTTPS.
  res.append('Set-Cookie', `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; SameSite=Lax${isHttps(req) ? '; Secure' : ''}`);
}
function currentUser(req: Request): User | undefined {
  const token = parseCookies(req).tf_session;
  const id = token ? sessions.get(token) : undefined;
  return id ? findUserById(id) : undefined;
}
function cartFor(req: Request) { return getCart(parseCookies(req).tf_cart); }
function ensureCart(req: Request, res: Response) {
  const existing = cartFor(req);
  if (existing) return existing;
  const c = newCart();
  setCookie(req, res, 'tf_cart', c.id, 60 * 60 * 24);
  return c;
}
const cartCount = (req: Request) => (cartFor(req)?.lines ?? []).reduce((s, l) => s + l.qty, 0);

function page(req: Request, res: Response, title: string, body: string, status = 200) {
  res.status(status).type('html').send(v.layout({ title, body, user: currentUser(req), cartCount: cartCount(req), path: req.path }));
}
function requireUser(role?: 'admin') {
  return (req: Request, res: Response, next: NextFunction) => {
    const u = currentUser(req);
    const isApi = req.path.startsWith('/api') || req.originalUrl.startsWith('/api');
    if (!u) return isApi ? res.status(401).json({ error: 'unauthenticated' }) : res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
    if (role && u.role !== role) return isApi ? res.status(403).json({ error: 'forbidden' }) : page(req, res, 'Forbidden', '<h1>Forbidden</h1>', 403);
    (req as Request & { user: User }).user = u;
    next();
  };
}
const userOf = (req: Request) => (req as Request & { user: User }).user;
const publicOrder = (o: Order) => o;

// ── HTML pages ────────────────────────────────────────────────────────
app.get('/favicon.ico', (_req, res) => res.redirect(301, '/static/favicon.svg'));
app.get('/', (req, res) => page(req, res, 'Home', v.homePage(products.slice(0, 3))));
app.get('/catalog', (req, res) => {
  const q = String(req.query.q ?? '').trim().toLowerCase();
  const category = String(req.query.category ?? '');
  const items = products.filter((p) => (!q || p.name.toLowerCase().includes(q)) && (!category || p.category === category));
  page(req, res, 'Catalog', v.catalogPage(items, String(req.query.q ?? ''), category));
});
app.get('/product/:id', (req, res) => {
  const p = products.find((x) => x.id === req.params.id);
  if (!p) return page(req, res, 'Not found', v.notFoundPage(), 404);
  page(req, res, p.name, v.productPage(p, reviews.filter((r) => r.productId === p.id)));
});
app.get('/cart', (req, res) => page(req, res, 'Cart', v.cartPage(priceCart(cartFor(req)))));
app.get('/checkout', requireUser(), (req, res) => {
  const priced = priceCart(cartFor(req));
  if (priced.items.length === 0) return res.redirect('/cart');
  page(req, res, 'Checkout', v.checkoutPage(priced.total, userOf(req)));
});
app.get('/orders', requireUser(), (req, res) =>
  page(req, res, 'My orders', v.ordersPage([...orders.values()].filter((o) => o.userId === userOf(req).id).reverse(), false)));
app.get('/orders/:id', requireUser(), (req, res) => {
  const o = orders.get(req.params.id);
  if (!o || (o.userId !== userOf(req).id && userOf(req).role !== 'admin')) return page(req, res, 'Not found', v.notFoundPage(), 404);
  page(req, res, `Order ${o.id}`, v.orderConfirmation(o));
});
app.get('/admin/orders', requireUser('admin'), (req, res) => page(req, res, 'Admin · Orders', v.ordersPage([...orders.values()].reverse(), true)));
app.get('/login', (req, res) => page(req, res, 'Sign in', v.loginPage(String(req.query.next ?? '/'))));

// ── Acme Workplace (enterprise module: expenses, approvals, leave, people, reports) ──
const wp = workplace();
app.use('/workplace', wp.html);
app.use('/api/workplace', wp.api);

// ── REST API ──────────────────────────────────────────────────────────
const api = express.Router();
api.get('/health', (_req, res) => res.json({ status: 'ok', uptimeSec: Math.round(process.uptime()), version: '1.0.0' }));

api.post('/auth/login', (req, res) => {
  const { email, password } = req.body ?? {};
  const u = typeof email === 'string' ? users.get(email.toLowerCase()) : undefined;
  if (!u || u.password !== password) return res.status(401).json({ error: 'Invalid email or password' });
  setCookie(req, res, 'tf_session', createSession(u.id), 60 * 60 * 12);
  res.json({ id: u.id, email: u.email, name: u.name, role: u.role });
});
api.post('/auth/logout', (req, res) => {
  const token = parseCookies(req).tf_session;
  if (token) sessions.delete(token);
  res.append('Set-Cookie', 'tf_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
  res.status(204).end();
});
api.post('/auth/register', (req, res) => {
  const { email, password, name } = req.body ?? {};
  if (typeof email !== 'string' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(422).json({ error: 'Invalid email' });
  if (typeof password !== 'string' || password.length < 8) return res.status(422).json({ error: 'Password must be at least 8 characters' });
  if (users.has(email.toLowerCase())) return res.status(409).json({ error: 'Email already registered' });
  const u = addUser({ email, password, name: String(name ?? email.split('@')[0]).slice(0, 60), role: 'customer' });
  res.status(201).json({ id: u.id, email: u.email, name: u.name, role: u.role });
});
api.get('/me', requireUser(), (req, res) => { const u = userOf(req); res.json({ id: u.id, email: u.email, name: u.name, role: u.role }); });

api.get('/products', (req, res) => {
  const category = req.query.category ? String(req.query.category) : undefined;
  const items = products.filter((p) => !category || p.category === category);
  res.json({ items, total: items.length });
});
api.get('/products/:id', (req, res) => {
  const p = products.find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: 'not_found' });
  res.json(p);
});
api.get('/products/:id/reviews', (req, res) => res.json(reviews.filter((r) => r.productId === req.params.id)));
api.post('/products/:id/reviews', (req, res) => {
  const p = products.find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: 'not_found' });
  const author = String(req.body?.author ?? '').trim();
  const comment = String(req.body?.comment ?? '').trim();
  if (!author || !comment) return res.status(422).json({ error: 'Name and review are required' });
  if (comment.length > 500 || author.length > 60) return res.status(422).json({ error: 'Review is too long' });
  // Stored verbatim; every renderer (server templates + client) treats it as text.
  const r = { id: 'r-' + (reviews.length + 1), productId: p.id, author, comment, createdAt: new Date().toISOString() };
  reviews.push(r);
  res.status(201).json(r);
});

api.get('/cart', (req, res) => res.json(priceCart(cartFor(req))));
api.post('/cart/items', (req, res) => {
  const { productId, qty = 1 } = req.body ?? {};
  const p = products.find((x) => x.id === productId);
  if (!p) return res.status(404).json({ error: 'not_found' });
  if (p.stock <= 0) return res.status(409).json({ error: 'Out of stock' });
  if (!Number.isInteger(qty) || qty < 1 || qty > 10) return res.status(422).json({ error: 'qty must be 1-10' });
  const cart = ensureCart(req, res);
  const line = cart.lines.find((l) => l.productId === p.id);
  if (line) line.qty = Math.min(10, line.qty + qty); else cart.lines.push({ productId: p.id, qty });
  res.status(201).json(priceCart(cart));
});
api.delete('/cart', (req, res) => { const c = cartFor(req); if (c) carts.delete(c.id); res.status(204).end(); });
api.post('/cart/promo', (req, res) => {
  const code = String(req.body?.code ?? '').trim().toUpperCase();
  const promo = PROMOS[code];
  if (!promo) return res.status(422).json({ error: 'Unknown promo code' });
  if (promo.expired) return res.status(422).json({ error: 'Promo expired' });
  const cart = ensureCart(req, res);
  cart.promo = code;
  res.json(priceCart(cart));
});

api.post('/orders', requireUser(), (req, res) => {
  const u = userOf(req);
  const cart = cartFor(req);
  const priced = priceCart(cart);
  if (!cart || priced.items.length === 0) return res.status(409).json({ error: 'Cart is empty' });
  const name = String(req.body?.shipping?.name ?? '').trim();
  const address = String(req.body?.shipping?.address ?? '').trim();
  if (!name || !address) return res.status(422).json({ error: 'Shipping name and address are required' });
  const o: Order = {
    id: nextOrderId(), userId: u.id, email: u.email, status: 'placed', items: priced.items,
    subtotal: priced.subtotal, discount: priced.discount, total: priced.total, promo: priced.promo,
    shipping: { name, address }, createdAt: new Date().toISOString(),
  };
  orders.set(o.id, o);
  carts.delete(cart.id);
  res.status(201).json(publicOrder(o));
});
api.get('/orders', requireUser(), (req, res) => res.json([...orders.values()].filter((o) => o.userId === userOf(req).id)));
api.get('/admin/orders', requireUser('admin'), (_req, res) => res.json([...orders.values()]));
api.patch('/admin/orders/:id', requireUser('admin'), (req, res) => {
  const o = orders.get(req.params.id);
  if (!o) return res.status(404).json({ error: 'not_found' });
  const status = req.body?.status;
  if (!['placed', 'shipped', 'cancelled'].includes(status)) return res.status(422).json({ error: 'Invalid status' });
  o.status = status;
  res.json(o);
});
app.use('/api', api);

// ── GraphQL ───────────────────────────────────────────────────────────
const schema = buildSchema(`
  type Product { id: ID!, sku: String!, name: String!, price: Float!, stock: Int!, category: String! }
  type Query { products(category: String): [Product!]!, product(id: ID!): Product }
`);
const rootValue = {
  products: ({ category }: { category?: string }) => products.filter((p) => !category || p.category === category),
  product: ({ id }: { id: string }) => products.find((p) => p.id === id) ?? null,
};
app.post('/graphql', async (req, res) => {
  const { query, variables, operationName } = req.body ?? {};
  if (typeof query !== 'string') return res.status(400).json({ errors: [{ message: 'Must provide query string.' }] });
  res.json(await graphql({ schema, source: query, rootValue, variableValues: variables, operationName }));
});

app.use((req, res) => (req.path.startsWith('/api') ? res.status(404).json({ error: 'not_found' }) : page(req, res, 'Not found', v.notFoundPage(), 404)));

app.listen(PORT, () => console.log(`[demo-app] TestForge Demo Shop on http://localhost:${PORT}`));
