import type { Order, Product, Review, User } from './store.js';

export const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const money = (n: number) => '$' + n.toFixed(2);

export function layout(opts: { title: string; user?: User; cartCount: number; body: string; path: string }) {
  const { title, user, cartCount, body, path } = opts;
  const link = (href: string, label: string, extra = '') =>
    `<a href="${href}"${path === href ? ' aria-current="page"' : ''}${extra}>${label}</a>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)} · TestForge Demo Shop</title>
  <link rel="icon" href="/static/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/static/app.css">
  <script src="/static/app.js" defer></script>
</head>
<body>
  <a class="skip-link" href="#main">Skip to content</a>
  <header class="site-header">
    <a class="brand" href="/">TestForge Shop</a>
    <button type="button" class="menu-toggle" aria-label="Open menu" aria-expanded="false" aria-controls="site-nav">☰</button>
    <nav id="site-nav" aria-label="Main">
      ${link('/', 'Home')}
      ${link('/catalog', 'Catalog')}
      ${link('/cart', `Cart <span class="badge" data-testid="cart-count">${cartCount}</span>`)}
      ${user ? link('/orders', 'My orders') : ''}
      ${user?.role === 'admin' ? link('/admin/orders', 'Admin') : ''}
      ${user
        ? `<span class="whoami" data-testid="current-user">${esc(user.email)}</span><button type="button" class="link-btn" data-action="logout">Sign out</button>`
        : link('/login', 'Sign in')}
    </nav>
  </header>
  <main id="main">
${body}
  </main>
  <footer class="site-footer"><p>Demo target for TestForge QA · build ${esc(process.env.DEMO_BUILD ?? 'local')}</p></footer>
</body>
</html>`;
}

export const productCard = (p: Product) => `
      <article class="card" data-testid="product-card" data-sku="${esc(p.sku)}">
        <div class="swatch swatch-${esc(p.category)}" aria-hidden="true"></div>
        <h2 class="card-title"><a href="/product/${esc(p.id)}">${esc(p.name)}</a></h2>
        <p class="muted">${esc(p.blurb)}</p>
        <p class="price" data-testid="product-price">${money(p.price)}</p>
        ${p.stock > 0
          ? `<button type="button" class="btn" data-action="add-to-cart" data-product-id="${esc(p.id)}">Add ${esc(p.name)} to cart</button>`
          : `<p class="out" role="note">Out of stock</p>`}
      </article>`;

export const homePage = (featured: Product[]) => `
    <section class="hero">
      <h1>TestForge Demo Shop</h1>
      <p class="lead">A deliberately small store for exercising every Playwright testing type.</p>
      <p class="muted">Server time: <time data-testid="live-clock">${new Date().toISOString()}</time></p>
      <a class="btn" href="/catalog">Browse catalog</a>
    </section>
    <section aria-labelledby="featured-heading">
      <h2 id="featured-heading">Featured</h2>
      <div class="grid">${featured.map(productCard).join('')}</div>
    </section>`;

export const catalogPage = (items: Product[], q: string, category: string) => `
    <h1>Catalog</h1>
    <form class="search" role="search" method="get" action="/catalog">
      <label for="q">Search products</label>
      <input id="q" name="q" type="search" value="${esc(q)}" autocomplete="off">
      <label for="category">Category</label>
      <select id="category" name="category">
        ${['', 'plans', 'hardware', 'merch'].map((c) => `<option value="${c}"${c === category ? ' selected' : ''}>${c || 'All'}</option>`).join('')}
      </select>
      <button type="submit" class="btn btn-secondary">Search</button>
    </form>
    <p class="muted" data-testid="result-count">${items.length} products</p>
    <div class="grid">${items.map(productCard).join('') || '<p role="status">No products match your search.</p>'}</div>`;

export const productPage = (p: Product, revs: Review[]) => `
    <article class="pdp" data-testid="pdp" data-product-id="${esc(p.id)}">
      <div class="swatch swatch-lg swatch-${esc(p.category)}" aria-hidden="true"></div>
      <div>
        <h1>${esc(p.name)}</h1>
        <p class="price" data-testid="product-price">${money(p.price)}</p>
        <p>${esc(p.blurb)}</p>
        <p class="muted">SKU ${esc(p.sku)} · ${p.stock > 0 ? `${p.stock} in stock` : 'Out of stock'}</p>
        ${p.stock > 0 ? `<button type="button" class="btn" data-action="add-to-cart" data-product-id="${esc(p.id)}">Add to cart</button>` : ''}
      </div>
    </article>
    <section aria-labelledby="reviews-heading" class="reviews">
      <h2 id="reviews-heading">Reviews</h2>
      <ul data-testid="review-list">${revs.map((r) => `<li data-testid="review"><strong>${esc(r.author)}</strong>: <span class="review-body">${esc(r.comment)}</span></li>`).join('')}</ul>
      <form data-form="review" data-product-id="${esc(p.id)}" novalidate>
        <label for="author">Your name</label>
        <input id="author" name="author" required maxlength="60">
        <label for="comment">Review</label>
        <textarea id="comment" name="comment" required maxlength="500" rows="3"></textarea>
        <p class="error" role="alert" data-testid="review-error" hidden></p>
        <button type="submit" class="btn btn-secondary">Post review</button>
      </form>
    </section>`;

export const cartPage = (priced: { items: { productId: string; name: string; qty: number; price: number }[]; subtotal: number; discount: number; total: number; promo?: string }) => `
    <h1>Your cart</h1>
    ${priced.items.length === 0 ? '<p role="status" data-testid="cart-empty">Your cart is empty.</p>' : `
    <div class="table-wrap"><table class="table" data-testid="cart-table">
      <caption class="sr-only">Items in your cart</caption>
      <thead><tr><th scope="col">Item</th><th scope="col">Qty</th><th scope="col">Price</th></tr></thead>
      <tbody>${priced.items.map((i) => `<tr data-testid="cart-line"><td>${esc(i.name)}</td><td>${i.qty}</td><td>${money(i.price * i.qty)}</td></tr>`).join('')}</tbody>
    </table></div>
    <form class="promo" data-form="promo" novalidate>
      <label for="promo">Promo code</label>
      <input id="promo" name="code" data-testid="promo-input" value="${esc(priced.promo ?? '')}" autocomplete="off">
      <button type="submit" class="btn btn-secondary">Apply promo</button>
      <p class="error" role="alert" data-testid="promo-error" hidden></p>
    </form>
    <dl class="totals">
      <dt>Subtotal</dt><dd data-testid="order-subtotal">${money(priced.subtotal)}</dd>
      <dt>Discount</dt><dd data-testid="order-discount">-${money(priced.discount)}</dd>
      <dt>Total</dt><dd data-testid="order-total">${money(priced.total)}</dd>
    </dl>
    <a class="btn" href="/checkout">Proceed to checkout</a>`}`;

export const checkoutPage = (total: number, user: User) => `
    <h1>Checkout</h1>
    <form data-form="checkout" class="stack" novalidate>
      <label for="ship-name">Full name</label>
      <input id="ship-name" name="name" required value="${esc(user.name)}" autocomplete="name">
      <label for="ship-address">Shipping address</label>
      <textarea id="ship-address" name="address" required rows="2" autocomplete="street-address"></textarea>
      <p class="error" role="alert" data-testid="checkout-error" hidden></p>
      <button type="submit" class="btn" data-testid="pay-now-btn">Pay ${money(total)} now</button>
    </form>`;

const statusBadge = (s: string) => `<span class="status status-${esc(s)}" data-testid="order-status">${esc(s[0].toUpperCase() + s.slice(1))}</span>`;

export const orderConfirmation = (o: Order) => `
    <h1>Thank you!</h1>
    <p role="status" data-testid="order-confirmation">Order <strong data-testid="order-id">${esc(o.id)}</strong> confirmed.</p>
    <p>Total charged: <span data-testid="order-total">${money(o.total)}</span> ${statusBadge(o.status)}</p>
    <a href="/orders">View all orders</a>`;

export const ordersPage = (list: Order[], admin: boolean) => `
    <h1>${admin ? 'All orders' : 'My orders'}</h1>
    ${list.length === 0 ? '<p role="status">No orders yet.</p>' : `
    <div class="table-wrap"><table class="table">
      <caption class="sr-only">${admin ? 'All customer orders' : 'Your orders'}</caption>
      <thead><tr><th scope="col">Order</th>${admin ? '<th scope="col">Customer</th>' : ''}<th scope="col">Total</th><th scope="col">Status</th>${admin ? '<th scope="col">Action</th>' : ''}</tr></thead>
      <tbody>${list.map((o) => `
        <tr data-testid="order-row-${esc(o.id)}">
          <td>${esc(o.id)}</td>${admin ? `<td>${esc(o.email)}</td>` : ''}
          <td>${money(o.total)}</td><td>${statusBadge(o.status)}</td>
          ${admin ? `<td>${o.status === 'placed' ? `<button type="button" class="btn btn-secondary" data-action="ship" data-order-id="${esc(o.id)}">Mark ${esc(o.id)} shipped</button>` : '—'}</td>` : ''}
        </tr>`).join('')}
      </tbody>
    </table></div>`}`;

export const loginPage = (next: string) => `
    <h1>Sign in</h1>
    <form data-form="login" class="stack" data-next="${esc(next)}" novalidate>
      <label for="email">Email</label>
      <input id="email" name="email" type="email" autocomplete="username" required>
      <label for="password">Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required>
      <p class="error" role="alert" data-testid="login-error" hidden></p>
      <button type="submit" class="btn">Sign in</button>
    </form>`;

export const notFoundPage = () => `<h1>Page not found</h1><p><a href="/">Back to home</a></p>`;
