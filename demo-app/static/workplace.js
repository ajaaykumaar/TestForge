// Acme Workplace client. Loaded under a strict CSP (script-src 'self').
(function () {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const bugs = document.body.dataset.bugs === '1';

  async function api(path, opts = {}) {
    const res = await fetch('/api/workplace' + path, {
      method: opts.method || 'GET',
      headers: Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {}),
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
    });
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) {
      const fields = data && data.fields ? ': ' + Object.values(data.fields).join('; ') : '';
      const err = new Error(((data && data.error) || 'Request failed (' + res.status + ')') + fields);
      err.status = res.status; err.data = data;
      throw err;
    }
    return data;
  }
  const show = (el, msg) => { if (el) { el.textContent = msg; el.hidden = !msg; } };

  // Navigation, language, logout
  const toggle = $('.menu-toggle');
  const nav = $('#wp-nav');
  if (toggle && nav) toggle.addEventListener('click', () => {
    const open = nav.classList.toggle('open');
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  });
  const langSel = $('[data-action="lang"]');
  if (langSel) langSel.addEventListener('change', () => langSel.form.submit());
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-action="logout"]');
    if (!b) return;
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    location.href = '/login?next=/workplace';
  });

  // ── New-claim wizard ───────────────────────────────────────────────
  const wiz = $('form[data-form="claim"]');
  if (wiz) {
    const rates = JSON.parse(wiz.dataset.rates);
    const threshold = Number(wiz.dataset.receiptThreshold);
    const steps = $$('fieldset[data-step]', wiz);
    const err = $('[data-testid="claim-error"]', wiz);
    const btn = (a) => $('[data-action="' + a + '"]', wiz);
    let step = 0;
    let receipt = null;
    const idemKey = 'claim-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    const values = () => ({
      title: wiz.title.value.trim(), category: wiz.category.value, amount: Number(wiz.amount.value), currency: wiz.currency.value,
      spentOn: wiz.spentOn.value, description: wiz.description.value.trim(), receipt,
    });
    const usd = () => Math.round(Number(wiz.amount.value || 0) * rates[wiz.currency.value] * 100) / 100;
    const preview = () => { const p = $('[data-testid="usd-preview"]', wiz); p.textContent = wiz.currency.value !== 'USD' && wiz.amount.value ? '≈ $' + usd().toFixed(2) + ' USD' : ''; };
    wiz.amount.addEventListener('input', preview);
    wiz.currency.addEventListener('change', preview);
    wiz.receipt.addEventListener('change', () => {
      const f = wiz.receipt.files[0];
      receipt = f ? { name: f.name, size: f.size, type: f.type } : null;
      $('[data-testid="receipt-name"]', wiz).textContent = f ? f.name + ' (' + Math.ceil(f.size / 1024) + ' KB)' : '';
    });
    function validateStep() {
      if (step === 0) {
        for (const el of $$('[required]', steps[0])) {
          if (!el.value.trim()) { el.setAttribute('aria-invalid', 'true'); el.focus(); return 'Please complete: ' + ($('label[for="' + el.id + '"]').textContent); }
          el.removeAttribute('aria-invalid');
        }
        if (!bugs && !(Number(wiz.amount.value) > 0)) { wiz.amount.setAttribute('aria-invalid', 'true'); return 'Amount must be greater than zero'; }
        if (wiz.spentOn.value > wiz.spentOn.max) return 'Date cannot be in the future';
      }
      if (step === 1) {
        if (usd() > threshold && !receipt) return 'A receipt is required for claims over $' + threshold;
        if (receipt && !['application/pdf', 'image/png', 'image/jpeg'].includes(receipt.type)) return 'Receipt must be a PDF, PNG or JPEG';
        if (receipt && receipt.size > 5 * 1024 * 1024) return 'Receipt must be 5 MB or smaller';
      }
      return '';
    }
    function go(n) {
      step = n;
      steps.forEach((s, i) => { s.hidden = i !== step; });
      $$('.wp-steps li').forEach((li, i) => { if (i === step) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current'); });
      btn('back').hidden = step === 0;
      btn('next').hidden = step === steps.length - 1;
      btn('submit').hidden = step !== steps.length - 1;
      if (step === 2) {
        const v = values();
        const rows = [['Title', v.title], ['Category', v.category], ['Amount', v.amount.toFixed(2) + ' ' + v.currency + (v.currency !== 'USD' ? ' (≈ $' + usd().toFixed(2) + ')' : '')], ['Date', v.spentOn], ['Purpose', v.description], ['Receipt', receipt ? receipt.name : 'None']];
        const dl = $('[data-testid="claim-review"]', wiz);
        dl.replaceChildren(...rows.flatMap(([k, val]) => { const dt = document.createElement('dt'); dt.textContent = k; const dd = document.createElement('dd'); dd.textContent = val; return [dt, dd]; }));
      }
      const first = $('input,select,textarea,button', steps[step]);
      if (first && step > 0) first.focus();
    }
    btn('next').addEventListener('click', () => { const m = validateStep(); show(err, m); if (!m) go(step + 1); });
    btn('back').addEventListener('click', () => { show(err, ''); go(step - 1); });
    async function save(submit) {
      show(err, '');
      try {
        const c = await api('/expenses', { method: 'POST', body: Object.assign(values(), { submit }), headers: { 'Idempotency-Key': idemKey } });
        location.href = '/workplace/expenses/' + encodeURIComponent(c.id);
      } catch (e2) { show(err, e2.message); }
    }
    btn('save-draft').addEventListener('click', () => save(false));
    wiz.addEventListener('submit', (e) => { e.preventDefault(); save(true); });
    go(0);
  }

  // ── Claim detail: transitions (reject needs a reason) ──────────────
  const detail = $('[data-testid="claim-detail"]');
  if (detail) {
    const err = $('[data-testid="claim-action-error"]');
    const dlg = $('[data-testid="reject-dialog"]');
    const move = async (to, note) => {
      try { await api('/expenses/' + encodeURIComponent(detail.dataset.claimId) + '/transition', { method: 'POST', body: { to, note } }); location.reload(); }
      catch (e) { show(err, e.message); }
    };
    $$('[data-transition]', detail).forEach((b) => b.addEventListener('click', () => {
      const to = b.dataset.transition;
      if (to !== 'rejected') return move(to);
      $('#reject-note', dlg).value = '';
      dlg.showModal();
    }));
    dlg.addEventListener('close', () => {
      if (dlg.returnValue !== 'confirm') return;
      const note = $('#reject-note', dlg).value.trim();
      if (!note) return show(err, 'A reason is required to reject');
      move('rejected', note);
    });
  }

  // ── Bulk approvals ─────────────────────────────────────────────────
  const bulk = $('form[data-form="bulk"]');
  if (bulk) {
    const all = $('[data-action="select-all"]', bulk);
    all.addEventListener('change', () => $$('input[name="ids"]', bulk).forEach((c) => { c.checked = all.checked; }));
    bulk.addEventListener('submit', async (e) => {
      e.preventDefault();
      const ids = $$('input[name="ids"]:checked', bulk).map((c) => c.value);
      const err = $('[data-testid="bulk-error"]', bulk);
      if (!ids.length) return show(err, 'Select at least one claim');
      try {
        const r = await fetch('/api/workplace/expenses/bulk', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids, to: $('[data-bulk]', bulk).dataset.bulk }) });
        const data = await r.json();
        const failed = (data.results || []).filter((x) => !x.ok);
        if (!r.ok && r.status !== 207) throw new Error(data.error || 'Request failed');
        if (failed.length) return show(err, failed.map((f) => f.id + ': ' + f.error).join('\n'));
        location.reload();
      } catch (e2) { show(err, e2.message); }
    });
  }

  // ── Leave ──────────────────────────────────────────────────────────
  const leave = $('form[data-form="leave"]');
  if (leave) {
    const out = $('[data-testid="leave-days"]', leave);
    const calc = async () => {
      if (!leave.from.value || !leave.to.value) { out.textContent = ''; return; }
      const r = await api('/leave/days?from=' + leave.from.value + '&to=' + leave.to.value);
      out.textContent = r.days + ' working day' + (r.days === 1 ? '' : 's');
    };
    leave.from.addEventListener('change', calc);
    leave.to.addEventListener('change', calc);
    leave.addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api('/leave', { method: 'POST', body: Object.fromEntries(new FormData(leave)) }); location.reload(); }
      catch (e2) { show($('[data-testid="leave-error"]', leave), e2.message); }
    });
  }
  $$('[data-leave]').forEach((b) => b.addEventListener('click', async () => {
    try { await api('/leave/' + encodeURIComponent(b.dataset.leave) + '/decision', { method: 'POST', body: { decision: b.dataset.decision } }); location.reload(); }
    catch (e) { b.textContent = e.message; }
  }));

  // ── People: inline phone edit ──────────────────────────────────────
  const phone = $('form[data-form="phone"]');
  if (phone) phone.addEventListener('submit', async (e) => {
    e.preventDefault();
    const status = $('[data-testid="phone-status"]', phone);
    try { await api('/people/me', { method: 'PATCH', body: { phone: phone.phone.value } }); status.textContent = 'Saved'; phone.phone.removeAttribute('aria-invalid'); }
    catch (e2) { status.textContent = e2.message; phone.phone.setAttribute('aria-invalid', 'true'); }
  });

  // ── Reports: async job with polling ────────────────────────────────
  const gen = $('[data-action="generate-report"]');
  if (gen) {
    if (bugs) console.error('TypeError: Cannot read properties of undefined (reading \'chartData\')'); // seeded bug
    gen.addEventListener('click', async () => {
      gen.disabled = true;
      const status = $('[data-testid="job-status"]');
      const bar = $('[data-testid="job-progress"]');
      const link = $('[data-testid="job-download"]');
      link.hidden = true; bar.hidden = false; bar.value = 0;
      try {
        let job = await api('/reports', { method: 'POST' });
        status.textContent = 'Queued…';
        while (job.status !== 'done' && job.status !== 'failed') {
          await new Promise((r) => setTimeout(r, 400));
          job = await api('/reports/' + job.id);
          bar.value = job.progress;
          status.textContent = job.status === 'running' ? 'Generating… ' + job.progress + '%' : job.status;
        }
        status.textContent = job.status === 'done' ? 'Report ready' : 'Report failed';
        if (job.downloadUrl) { link.href = job.downloadUrl; link.hidden = false; }
      } catch (e) { status.textContent = e.message; }
      gen.disabled = false;
    });
  }
})();
