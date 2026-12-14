import { esc } from '../views.js';
import { CATEGORIES, CURRENCIES, RECEIPT_REQUIRED_OVER_USD, type Claim, type ClaimStatus, type Employee, type LeaveRequest } from './store.js';

export type WpRole = 'employee' | 'manager' | 'finance';
export interface WpUser { email: string; name: string; role: WpRole }
export const LOCALES = { en: 'en-US', de: 'de-DE', hi: 'hi-IN', ja: 'ja-JP' } as const;
export type Lang = keyof typeof LOCALES;

const fmtMoney = (lang: Lang, n: number, cur = 'USD') => new Intl.NumberFormat(LOCALES[lang], { style: 'currency', currency: cur }).format(n);
const fmtDate = (lang: Lang, iso: string) => new Intl.DateTimeFormat(LOCALES[lang], { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(iso));
const label = (s: string) => s[0].toUpperCase() + s.slice(1);
export const statusPill = (s: ClaimStatus | string) => `<span class="wp-pill wp-${esc(s)}" data-testid="claim-status">${esc(label(s))}</span>`;

export function wpLayout(o: { title: string; body: string; user?: WpUser; path: string; lang: Lang; unread: number; bugs: boolean }) {
  const link = (href: string, text: string) => `<a href="${href}"${o.path === href || (href !== '/workplace' && o.path.startsWith(href)) ? ' aria-current="page"' : ''}>${text}</a>`;
  return `<!DOCTYPE html>
<html lang="${o.lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(o.title)} · Acme Workplace</title>
  <link rel="icon" href="/static/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/static/app.css">
  <link rel="stylesheet" href="/static/workplace.css">
  <script src="/static/workplace.js" defer></script>
</head>
<body class="wp" data-bugs="${o.bugs ? '1' : '0'}">
  <a class="skip-link" href="#main">Skip to content</a>
  <header class="site-header wp-header">
    <a class="brand" href="/workplace">Acme Workplace</a>
    <button type="button" class="menu-toggle" aria-label="Open menu" aria-expanded="false" aria-controls="wp-nav">☰</button>
    <nav id="wp-nav" aria-label="Workplace">
      ${o.user ? `${link('/workplace', 'Dashboard')}${link('/workplace/expenses', 'Expenses')}${o.user.role !== 'employee' ? link('/workplace/approvals', 'Approvals') : ''}${link('/workplace/leave', 'Leave')}${link('/workplace/people', 'People')}${link('/workplace/reports', 'Reports')}` : ''}
      <form method="get" class="wp-lang" action="${esc(o.path)}"><label for="wp-lang" class="sr-only">Language</label>
        <select id="wp-lang" name="lang" data-action="lang">${(Object.keys(LOCALES) as Lang[]).map((l) => `<option value="${l}"${l === o.lang ? ' selected' : ''}>${{ en: 'English', de: 'Deutsch', hi: 'हिन्दी', ja: '日本語' }[l]}</option>`).join('')}</select></form>
      ${o.user ? `<a href="/workplace/notifications" class="wp-bell" aria-label="Notifications, ${o.unread} unread">🔔<span class="badge" data-testid="wp-unread">${o.unread}</span></a>
        <span class="whoami" data-testid="wp-user">${esc(o.user.name)} · ${esc(label(o.user.role))}</span>
        <button type="button" class="link-btn" data-action="logout">Sign out</button>` : `<a href="/login?next=/workplace">Sign in</a>`}
      <a href="/">Shop</a>
    </nav>
  </header>
  <main id="main">
${o.body}
  </main>
  <footer class="site-footer"><p>Acme Workplace · enterprise demo for TestForge QA${o.bugs ? ' · <strong>seeded bugs ON</strong>' : ''}</p></footer>
</body>
</html>`;
}

export function dashboard(lang: Lang, u: WpUser, s: { mine: Claim[]; pendingApprovals: number; toReimburse: number; byCategory: Record<string, number>; leaveBalance: number }, bugs: boolean) {
  const max = Math.max(1, ...Object.values(s.byCategory));
  const bars = CATEGORIES.map((c, i) => {
    const v = s.byCategory[c] ?? 0;
    const h = Math.round((v / max) * 120);
    return `<g><rect x="${20 + i * 60}" y="${140 - h}" width="40" height="${h}" class="wp-bar"><title>${label(c)}: ${fmtMoney(lang, v)}</title></rect><text x="${40 + i * 60}" y="158" text-anchor="middle" class="wp-axis">${label(c).slice(0, 5)}</text></g>`;
  }).join('');
  const open = s.mine.filter((c) => c.status === 'submitted' || c.status === 'approved');
  return `
    <h1>Welcome, ${esc(u.name.split(' ')[0])}</h1>
    <section class="wp-kpis" aria-label="Key figures">
      <article class="wp-kpi"><h2>Open claims</h2><p data-testid="kpi-open">${open.length}</p></article>
      <article class="wp-kpi"><h2>Awaiting payout</h2><p data-testid="kpi-payout">${fmtMoney(lang, open.filter((c) => c.status === 'approved').reduce((t, c) => t + c.amountUsd, 0))}</p></article>
      ${u.role !== 'employee' ? `<article class="wp-kpi"><h2>${u.role === 'finance' ? 'To reimburse' : 'To approve'}</h2><p data-testid="kpi-approvals">${u.role === 'finance' ? s.toReimburse : s.pendingApprovals}</p></article>` : ''}
      <article class="wp-kpi"><h2>Leave balance</h2><p data-testid="kpi-leave">${s.leaveBalance} days</p></article>
    </section>
    <section aria-labelledby="chart-h" class="wp-card">
      <h2 id="chart-h">Spend by category (USD, last 90 days)</h2>
      <svg role="img" aria-label="Bar chart of spend by category" viewBox="0 0 380 170" class="wp-chart" data-testid="spend-chart">${bars}</svg>
      ${bugs ? '<img src="/static/workplace/missing-chart-legend.png" alt="Chart legend" width="200" height="20">' : ''}
    </section>
    <p><a class="btn" href="/workplace/expenses/new">New expense claim</a> <a class="btn btn-secondary" href="/workplace/leave">Request leave</a></p>`;
}

export function expensesPage(lang: Lang, rows: Claim[], q: { status: string; category: string; q: string; sort: string; dir: string; page: number; pages: number; total: number }, scope: 'mine' | 'all', bugs: boolean) {
  // Links keep the current scope and filters (sorting the team list must not fall back to 'my claims').
  const base: Record<string, string> = { status: q.status, category: q.category, q: q.q, ...(scope === 'all' ? { scope: 'all' } : {}) };
  const th = (key: string, text: string) => {
    const active = q.sort === key;
    const dir = active && q.dir === 'asc' ? 'desc' : 'asc';
    const params = new URLSearchParams({ ...base, sort: key, dir, page: '1' });
    return `<th scope="col" aria-sort="${active ? (q.dir === 'asc' ? 'ascending' : 'descending') : 'none'}"><a href="?${params}">${text}${active ? (q.dir === 'asc' ? ' ▲' : ' ▼') : ''}</a></th>`;
  };
  const pageLink = (p: number, text: string) => { const params = new URLSearchParams({ ...base, sort: q.sort, dir: q.dir, page: String(p) }); return `<a href="?${params}"${p === q.page ? ' aria-current="page"' : ''}>${text}</a>`; };
  return `
    <div class="wp-titlebar"><h1>${scope === 'all' ? 'All expense claims' : 'My expense claims'}</h1>
      <div><a class="btn" href="/workplace/expenses/new">New claim</a> <a class="btn btn-secondary" href="/api/workplace/expenses.csv?${new URLSearchParams(base)}" download data-testid="export-csv">Export CSV</a></div></div>
    <form class="wp-filters" method="get" role="search">
      ${scope === 'all' ? '<input type="hidden" name="scope" value="all">' : ''}
      <label for="f-q">Search</label><input id="f-q" name="q" type="search" value="${esc(q.q)}" placeholder="Title or ID">
      ${bugs ? '' : '<label for="f-status">Status</label>'}<select id="f-status" name="status"><option value="">All statuses</option>${['draft', 'submitted', 'approved', 'rejected', 'reimbursed'].map((s) => `<option value="${s}"${s === q.status ? ' selected' : ''}>${label(s)}</option>`).join('')}</select>
      <label for="f-cat">Category</label><select id="f-cat" name="category"><option value="">All categories</option>${CATEGORIES.map((c) => `<option value="${c}"${c === q.category ? ' selected' : ''}>${label(c)}</option>`).join('')}</select>
      <button type="submit" class="btn btn-secondary">Filter</button>
    </form>
    <p class="muted" data-testid="claims-count" role="status">${q.total} claim${q.total === 1 ? '' : 's'}</p>
    ${rows.length ? `<div class="table-wrap" tabindex="0" role="region" aria-label="Expense claims"><table class="table" data-testid="claims-table">
      <caption class="sr-only">Expense claims</caption>
      <thead><tr>${th('id', 'ID')}${th('title', 'Title')}${scope === 'all' ? '<th scope="col">Employee</th>' : ''}${th('category', 'Category')}${th('spentOn', 'Date')}${th('amountUsd', 'Amount')}${th('status', 'Status')}</tr></thead>
      <tbody>${rows.map((c) => `<tr data-testid="claim-row" data-claim-id="${esc(c.id)}"><td><a href="/workplace/expenses/${esc(c.id)}">${esc(c.id)}</a></td><td>${esc(c.title)}</td>${scope === 'all' ? `<td>${esc(c.owner)}</td>` : ''}<td>${esc(label(c.category))}</td><td>${fmtDate(lang, c.spentOn)}</td><td class="num">${fmtMoney(lang, c.amount, c.currency)}${c.currency !== 'USD' ? ` <span class="muted">(${fmtMoney(lang, c.amountUsd)})</span>` : ''}</td><td>${statusPill(c.status)}</td></tr>`).join('')}</tbody>
    </table></div>
    <nav class="wp-pager" aria-label="Pagination">${q.page > 1 ? pageLink(q.page - 1, '‹ Previous') : ''}${Array.from({ length: q.pages }, (_, i) => pageLink(i + 1, String(i + 1))).join('')}${q.page < q.pages ? pageLink(q.page + 1, 'Next ›') : ''}</nav>` : '<p role="status" data-testid="claims-empty">No claims match these filters.</p>'}`;
}

export function newClaimWizard(today: string) {
  return `
    <h1>New expense claim</h1>
    <ol class="wp-steps" aria-label="Progress"><li aria-current="step" data-step-label="1">Details</li><li data-step-label="2">Receipt</li><li data-step-label="3">Review</li></ol>
    <form data-form="claim" class="stack wp-wizard" novalidate data-receipt-threshold="${RECEIPT_REQUIRED_OVER_USD}" data-rates='${JSON.stringify(CURRENCIES)}'>
      <fieldset data-step="1"><legend>Details</legend>
        <label for="c-title">Title</label><input id="c-title" name="title" required maxlength="120">
        <label for="c-category">Category</label><select id="c-category" name="category" required><option value="">Choose…</option>${CATEGORIES.map((c) => `<option value="${c}">${label(c)}</option>`).join('')}</select>
        <div class="wp-row"><div><label for="c-amount">Amount</label><input id="c-amount" name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required></div>
        <div><label for="c-currency">Currency</label><select id="c-currency" name="currency">${Object.keys(CURRENCIES).map((c) => `<option>${c}</option>`).join('')}</select></div></div>
        <p class="muted" data-testid="usd-preview" aria-live="polite"></p>
        <label for="c-date">Date of expense</label><input id="c-date" name="spentOn" type="date" max="${today}" required>
        <label for="c-desc">Business purpose</label><textarea id="c-desc" name="description" rows="3" maxlength="1000" required></textarea>
      </fieldset>
      <fieldset data-step="2" hidden><legend>Receipt</legend>
        <p class="muted">A receipt is required for claims over $${RECEIPT_REQUIRED_OVER_USD} (USD equivalent). PDF, PNG or JPEG, up to 5 MB.</p>
        <label for="c-receipt">Receipt file</label><input id="c-receipt" name="receipt" type="file" accept="application/pdf,image/png,image/jpeg">
        <p data-testid="receipt-name" class="muted"></p>
      </fieldset>
      <fieldset data-step="3" hidden><legend>Review</legend><dl class="wp-review" data-testid="claim-review"></dl></fieldset>
      <p class="error" role="alert" data-testid="claim-error" hidden></p>
      <div class="wp-actions">
        <button type="button" class="btn btn-secondary" data-action="back" hidden>Back</button>
        <button type="button" class="btn btn-secondary" data-action="save-draft">Save draft</button>
        <button type="button" class="btn" data-action="next">Next</button>
        <button type="submit" class="btn" data-action="submit" hidden>Submit for approval</button>
      </div>
    </form>`;
}

export function claimDetail(lang: Lang, c: Claim, can: { submit: boolean; approve: boolean; reimburse: boolean; withdraw: boolean }) {
  return `
    <div class="wp-titlebar"><h1>${esc(c.title)}</h1>${statusPill(c.status)}</div>
    <article class="wp-card" data-testid="claim-detail" data-claim-id="${esc(c.id)}" data-version="${c.version}">
      <dl class="wp-dl">
        <dt>Claim</dt><dd data-testid="claim-id">${esc(c.id)}</dd>
        <dt>Employee</dt><dd>${esc(c.owner)}</dd>
        <dt>Category</dt><dd>${esc(label(c.category))}</dd>
        <dt>Amount</dt><dd data-testid="claim-amount">${fmtMoney(lang, c.amount, c.currency)}${c.currency !== 'USD' ? ` (${fmtMoney(lang, c.amountUsd)})` : ''}</dd>
        <dt>Date</dt><dd>${fmtDate(lang, c.spentOn)}</dd>
        <dt>Purpose</dt><dd class="wp-pre">${esc(c.description)}</dd>
        <dt>Receipt</dt><dd>${c.receipt ? `${esc(c.receipt.name)} (${Math.round(c.receipt.size / 1024)} KB)` : '—'}</dd>
        ${c.decisionNote ? `<dt>Decision note</dt><dd data-testid="decision-note">${esc(c.decisionNote)}</dd>` : ''}
      </dl>
      <div class="wp-actions" data-claim-actions>
        ${can.submit ? '<button type="button" class="btn" data-transition="submitted">Submit for approval</button>' : ''}
        ${can.withdraw ? '<button type="button" class="btn btn-secondary" data-transition="draft">Withdraw</button>' : ''}
        ${can.approve ? '<button type="button" class="btn" data-transition="approved">Approve</button><button type="button" class="btn btn-danger" data-transition="rejected">Reject</button>' : ''}
        ${can.reimburse ? '<button type="button" class="btn" data-transition="reimbursed">Mark reimbursed</button><button type="button" class="btn btn-danger" data-transition="rejected">Reject</button>' : ''}
      </div>
      <p class="error" role="alert" data-testid="claim-action-error" hidden></p>
    </article>
    <section class="wp-card" aria-labelledby="audit-h"><h2 id="audit-h">History</h2>
      <ol class="wp-timeline" data-testid="audit-trail">${c.audit.map((a) => `<li><time datetime="${esc(a.at)}">${fmtDate(lang, a.at)}</time> <strong>${esc(label(a.action))}</strong> by ${esc(a.by)}${a.note ? ` — <q>${esc(a.note)}</q>` : ''}</li>`).join('')}</ol>
    </section>
    <dialog class="wp-dialog" data-testid="reject-dialog" aria-labelledby="reject-h">
      <form method="dialog" class="stack"><h2 id="reject-h">Reject claim</h2>
        <label for="reject-note">Reason (required)</label><textarea id="reject-note" rows="3" required maxlength="500"></textarea>
        <div class="wp-actions"><button value="cancel" class="btn btn-secondary">Cancel</button><button value="confirm" class="btn btn-danger" data-action="confirm-reject">Reject claim</button></div>
      </form>
    </dialog>`;
}

export function approvalsPage(lang: Lang, list: Claim[], role: WpRole) {
  return `
    <h1>${role === 'finance' ? 'Reimbursements' : 'Approvals'}</h1>
    <p class="muted" data-testid="approvals-count">${list.length} waiting</p>
    ${list.length ? `<form data-form="bulk" class="stack"><div class="table-wrap" tabindex="0" role="region" aria-label="Claims waiting for you"><table class="table" data-testid="approvals-table">
      <caption class="sr-only">Claims waiting for you</caption>
      <thead><tr><th scope="col"><input type="checkbox" data-action="select-all" aria-label="Select all"></th><th scope="col">Claim</th><th scope="col">Employee</th><th scope="col">Amount (USD)</th><th scope="col">Submitted</th></tr></thead>
      <tbody>${list.map((c) => `<tr data-testid="approval-row" data-claim-id="${esc(c.id)}"><td><input type="checkbox" name="ids" value="${esc(c.id)}" aria-label="Select ${esc(c.id)}"></td><td><a href="/workplace/expenses/${esc(c.id)}">${esc(c.id)} · ${esc(c.title)}</a></td><td>${esc(c.owner)}</td><td class="num">${fmtMoney(lang, c.amountUsd)}</td><td>${fmtDate(lang, c.updatedAt)}</td></tr>`).join('')}</tbody>
    </table></div>
    <div class="wp-actions"><button type="submit" class="btn" data-bulk="${role === 'finance' ? 'reimbursed' : 'approved'}">${role === 'finance' ? 'Reimburse selected' : 'Approve selected'}</button></div>
    <p class="error" role="alert" data-testid="bulk-error" hidden></p></form>` : '<p role="status" data-testid="approvals-empty">Nothing waiting. 🎉</p>'}`;
}

export function leavePage(lang: Lang, mine: LeaveRequest[], team: LeaveRequest[], balance: number, isManager: boolean) {
  const row = (l: LeaveRequest, approve: boolean) => `<tr data-testid="leave-row" data-leave-id="${esc(l.id)}"><td>${esc(l.owner)}</td><td>${fmtDate(lang, l.from)} – ${fmtDate(lang, l.to)}</td><td class="num">${l.days}</td><td>${esc(label(l.type))}</td><td>${statusPill(l.status)}</td>${approve ? `<td>${l.status === 'pending' ? `<button type="button" class="btn btn-secondary" data-leave="${esc(l.id)}" data-decision="approved">Approve</button> <button type="button" class="btn btn-danger" data-leave="${esc(l.id)}" data-decision="rejected">Reject</button>` : '—'}</td>` : ''}</tr>`;
  return `
    <h1>Leave</h1>
    <p>Balance: <strong data-testid="leave-balance">${balance}</strong> days</p>
    <form data-form="leave" class="stack wp-card" novalidate>
      <h2>Request leave</h2>
      <div class="wp-row"><div><label for="l-from">From</label><input id="l-from" name="from" type="date" required></div><div><label for="l-to">To</label><input id="l-to" name="to" type="date" required></div></div>
      <p class="muted" data-testid="leave-days" aria-live="polite"></p>
      <label for="l-type">Type</label><select id="l-type" name="type"><option value="annual">Annual</option><option value="sick">Sick</option><option value="unpaid">Unpaid</option></select>
      <label for="l-reason">Reason</label><input id="l-reason" name="reason" maxlength="200">
      <p class="error" role="alert" data-testid="leave-error" hidden></p>
      <button type="submit" class="btn">Request leave</button>
    </form>
    <h2>My requests</h2>
    ${mine.length ? `<div class="table-wrap" tabindex="0" role="region" aria-label="My leave requests"><table class="table"><thead><tr><th scope="col">Employee</th><th scope="col">Dates</th><th scope="col">Days</th><th scope="col">Type</th><th scope="col">Status</th></tr></thead><tbody>${mine.map((l) => row(l, false)).join('')}</tbody></table></div>` : '<p class="muted">None yet.</p>'}
    ${isManager ? `<h2>Team requests</h2>${team.length ? `<div class="table-wrap" tabindex="0" role="region" aria-label="Team leave requests"><table class="table" data-testid="team-leave"><thead><tr><th scope="col">Employee</th><th scope="col">Dates</th><th scope="col">Days</th><th scope="col">Type</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead><tbody>${team.map((l) => row(l, true)).join('')}</tbody></table></div>` : '<p class="muted">No team requests.</p>'}` : ''}`;
}

export function peoplePage(list: Employee[], q: string, dept: string, page: number, pages: number, total: number, bugs: boolean) {
  return `
    <h1>People</h1>
    <form class="wp-filters" method="get" role="search">
      <label for="p-q">Search people</label><input id="p-q" name="q" type="search" value="${esc(q)}" data-action="live-search" autocomplete="off">
      <label for="p-dept">Department</label><select id="p-dept" name="dept"><option value="">All departments</option>${['Engineering', 'Sales', 'Marketing', 'Finance', 'People', 'Support'].map((d) => `<option${d === dept ? ' selected' : ''}>${d}</option>`).join('')}</select>
      <button type="submit" class="btn btn-secondary">Search</button>
    </form>
    ${bugs && q ? `<p class="muted">Results for <span data-testid="echo">${q}</span></p>` : ''}
    <p class="muted" data-testid="people-count" role="status">${total} people</p>
    <ul class="wp-people" data-testid="people-list">${list.map((e) => `<li class="wp-card" data-testid="person"><a href="/workplace/people/${esc(e.id)}"><strong>${esc(e.name)}</strong></a><span>${esc(e.title)} · ${esc(e.department)}</span><span class="muted">${esc(e.location)}</span></li>`).join('')}</ul>
    <nav class="wp-pager" aria-label="Pagination">${Array.from({ length: pages }, (_, i) => `<a href="?${new URLSearchParams({ q, dept, page: String(i + 1) })}"${i + 1 === page ? ' aria-current="page"' : ''}>${i + 1}</a>`).join('')}</nav>`;
}

export function personPage(e: Employee, editable: boolean) {
  return `
    <h1>${esc(e.name)}</h1>
    <article class="wp-card" data-testid="person-card" data-employee-id="${esc(e.id)}">
      <dl class="wp-dl"><dt>Title</dt><dd>${esc(e.title)}</dd><dt>Department</dt><dd>${esc(e.department)}</dd><dt>Location</dt><dd>${esc(e.location)}</dd>
        <dt>Email</dt><dd><a href="mailto:${esc(e.email)}">${esc(e.email)}</a></dd><dt>Manager</dt><dd>${esc(e.managerEmail ?? '—')}</dd>
        <dt>Phone</dt><dd>${editable ? `<form data-form="phone" class="wp-inline" novalidate><label for="phone" class="sr-only">Phone</label><input id="phone" name="phone" value="${esc(e.phone)}" type="tel" pattern="^\\+?[0-9 ()-]{7,20}$"><button class="btn btn-secondary" type="submit">Save</button><span role="status" data-testid="phone-status"></span></form>` : esc(e.phone)}</dd></dl>
    </article>`;
}

export function reportsPage(jobs: { id: string; status: string; progress: number; createdAt: string }[]) {
  return `
    <h1>Reports</h1>
    <section class="wp-card"><h2>Monthly expense report</h2>
      <p class="muted">Generated in the background. Large months take a few seconds.</p>
      <button type="button" class="btn" data-action="generate-report">Generate report</button>
      <p role="status" data-testid="job-status" aria-live="polite"></p>
      <progress max="100" value="0" data-testid="job-progress" hidden></progress>
      <a data-testid="job-download" hidden download>Download report</a>
    </section>
    <section class="wp-card"><h2>Recent jobs</h2><ul data-testid="job-list">${jobs.map((j) => `<li>${esc(j.id)} · ${esc(j.status)} · ${j.progress}%</li>`).join('') || '<li class="muted">None yet.</li>'}</ul></section>`;
}

export function noticesPage(list: { text: string; link: string; at: string; read: boolean }[], lang: Lang) {
  return `<h1>Notifications</h1><ul class="wp-notices" data-testid="notices">${list.map((n) => `<li class="${n.read ? '' : 'unread'}"><a href="${esc(n.link)}">${esc(n.text)}</a> <time class="muted">${fmtDate(lang, n.at)}</time></li>`).join('') || '<li class="muted">You are all caught up.</li>'}</ul>`;
}
