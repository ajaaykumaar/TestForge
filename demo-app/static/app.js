// TestForge demo shop client. Loaded under a strict CSP (script-src 'self').
(function () {
  const $ = (sel, root = document) => root.querySelector(sel);

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      method: opts.method || 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
    });
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) throw new Error((data && data.error) || 'Request failed (' + res.status + ')');
    return data;
  }

  function showError(el, msg) { el.textContent = msg; el.hidden = false; }

  // Mobile navigation
  const toggle = $('.menu-toggle');
  const nav = $('#site-nav');
  if (toggle && nav) {
    toggle.addEventListener('click', () => {
      const open = nav.classList.toggle('open');
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    });
  }

  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'add-to-cart') {
      btn.disabled = true;
      try {
        const cart = await api('/api/cart/items', { method: 'POST', body: { productId: btn.dataset.productId, qty: 1 } });
        const count = cart.items.reduce((s, i) => s + i.qty, 0);
        $('[data-testid="cart-count"]').textContent = String(count);
        btn.textContent = 'Added ✓';
      } catch (err) {
        btn.textContent = 'Could not add — retry';
      } finally { btn.disabled = false; }
    }
    try {
      if (action === 'logout') {
        await api('/api/auth/logout', { method: 'POST' });
        location.href = '/';
      }
      if (action === 'ship') {
        btn.disabled = true;
        await api('/api/admin/orders/' + encodeURIComponent(btn.dataset.orderId), { method: 'PATCH', body: { status: 'shipped' } });
        location.reload();
      }
    } catch (err) {
      btn.disabled = false;
      btn.textContent = 'Failed — retry';
    }
  });

  document.addEventListener('submit', async (e) => {
    const form = e.target.closest('form[data-form]');
    if (!form) return;
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form).entries());
    const kind = form.dataset.form;
    try {
      if (kind === 'login') {
        await api('/api/auth/login', { method: 'POST', body: fd });
        const next = form.dataset.next || '/';
        location.href = next.startsWith('/') && !next.startsWith('//') ? next : '/';
      } else if (kind === 'promo') {
        await api('/api/cart/promo', { method: 'POST', body: fd });
        location.reload();
      } else if (kind === 'checkout') {
        const order = await api('/api/orders', { method: 'POST', body: { shipping: fd } });
        location.href = '/orders/' + encodeURIComponent(order.id);
      } else if (kind === 'review') {
        const r = await api('/api/products/' + encodeURIComponent(form.dataset.productId) + '/reviews', { method: 'POST', body: fd });
        const li = document.createElement('li');
        li.dataset.testid = 'review';
        const strong = document.createElement('strong');
        strong.textContent = r.author;                 // textContent: never parsed as HTML
        const body = document.createElement('span');
        body.className = 'review-body';
        body.textContent = r.comment;
        li.append(strong, ': ', body);
        $('[data-testid="review-list"]').append(li);
        form.reset();
        $('[data-testid="review-error"]').hidden = true;
      }
    } catch (err) {
      const errEl = form.querySelector('[role="alert"]');
      if (errEl) showError(errEl, err.message);
    }
  });
})();
