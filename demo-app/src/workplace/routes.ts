/**
 * Acme Workplace routes (HTML + REST under /api/workplace).
 *
 * QA surface: RBAC (employee / manager / finance), four-eyes approval, a claim state machine (409 on
 * invalid transitions), optimistic locking (If-Match → 412), idempotent submits (Idempotency-Key),
 * rate limiting (429 + Retry-After), multipart-free receipt metadata, async report jobs (202 + polling),
 * CSV export, pagination / sort / filter, locales, notifications and an audit trail.
 *
 * DEMO_BUGS=1 turns on deliberate defects for exploratory-testing demos (never on by default):
 *   500 on a search with a quote · negative amounts accepted · reflected XSS in People search (CSP relaxed there)
 *   broken image on the dashboard · console error on Reports · unlabeled Status filter · slow Approvals page (3.5s)
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import { addUser, findUserById, sessions, users } from '../store.js';
import {
  businessDays, CATEGORIES, CATEGORY_LIMIT_USD, claims, CURRENCIES, employees, idempotency, jobs, leaves, newId, notices, notify,
  RECEIPT_REQUIRED_OVER_USD, seedWorkplace, toUsd, TRANSITIONS, type Category, type Claim, type ClaimStatus,
} from './store.js';
import * as v from './views.js';

const BUGS = process.env.DEMO_BUGS === '1';
const PAGE_SIZE = 10;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function workplace() {
  addUser({ email: 'manager@testforge.dev', password: 'Manager#2024', name: 'Morgan Manager', role: 'customer' });
  seedWorkplace();
  const router = express.Router();

  // ── session / role ────────────────────────────────────────────────
  const cookie = (req: Request, name: string) => (req.headers.cookie ?? '').split(';').map((p) => p.trim().split('=')).find(([k]) => k === name)?.[1];
  function who(req: Request): v.WpUser | undefined {
    const token = cookie(req, 'tf_session');
    const id = token ? sessions.get(decodeURIComponent(token)) : undefined;
    const u = id ? findUserById(id) : undefined;
    if (!u) return undefined;
    const isManager = [...employees.values()].some((e) => e.managerEmail === u.email);
    return { email: u.email, name: u.name, role: u.role === 'admin' ? 'finance' : isManager ? 'manager' : 'employee' };
  }
  const lang = (req: Request): v.Lang => {
    const q = String(req.query.lang ?? cookie(req, 'wp_lang') ?? 'en');
    return (q in v.LOCALES ? q : 'en') as v.Lang;
  };
  const unread = (email: string) => notices.filter((n) => n.to === email && !n.read).length;
  function page(req: Request, res: Response, title: string, body: string, status = 200) {
    if (req.query.lang && String(req.query.lang) in v.LOCALES) res.append('Set-Cookie', `wp_lang=${String(req.query.lang)}; Path=/; Max-Age=31536000; SameSite=Lax`);
    const u = who(req);
    res.status(status).type('html').send(v.wpLayout({ title, body, user: u, path: req.path === '/' ? '/workplace' : `/workplace${req.path}`, lang: lang(req), unread: u ? unread(u.email) : 0, bugs: BUGS }));
  }
  const need = (...roles: v.WpRole[]) => (req: Request, res: Response, next: NextFunction) => {
    const u = who(req);
    const api = req.baseUrl.startsWith('/api');
    if (!u) return api ? res.status(401).json({ error: 'unauthenticated' }) : res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
    if (roles.length && !roles.includes(u.role)) return api ? res.status(403).json({ error: 'forbidden' }) : page(req, res, 'Forbidden', '<h1>Forbidden</h1><p>You do not have access to this page.</p>', 403);
    (req as Request & { wp: v.WpUser }).wp = u;
    next();
  };
  const me = (req: Request) => (req as Request & { wp: v.WpUser }).wp;

  const managerOf = (email: string) => employees.get(email)?.managerEmail;
  const visible = (u: v.WpUser, c: Claim) => c.owner === u.email || u.role === 'finance' || (u.role === 'manager' && managerOf(c.owner) === u.email);

  function query(u: v.WpUser, scope: 'mine' | 'all', raw: Record<string, unknown>) {
    const q = { status: String(raw.status ?? ''), category: String(raw.category ?? ''), q: String(raw.q ?? '').trim(), sort: String(raw.sort ?? 'spentOn'), dir: raw.dir === 'asc' ? 'asc' : 'desc', page: Math.max(1, Number(raw.page) || 1) };
    if (BUGS && q.q.includes("'")) throw new Error(`SQL syntax error near '${q.q}' at line 1`); // seeded bug: unescaped search
    let list = [...claims.values()].filter((c) => (scope === 'mine' ? c.owner === u.email : visible(u, c)));
    if (q.status) list = list.filter((c) => c.status === q.status);
    if (q.category) list = list.filter((c) => c.category === q.category);
    if (q.q) { const s = q.q.toLowerCase(); list = list.filter((c) => c.title.toLowerCase().includes(s) || c.id.toLowerCase().includes(s)); }
    const key = (['id', 'title', 'category', 'spentOn', 'amountUsd', 'status'].includes(q.sort) ? q.sort : 'spentOn') as keyof Claim;
    list.sort((a, b) => (a[key]! < b[key]! ? -1 : a[key]! > b[key]! ? 1 : 0) * (q.dir === 'asc' ? 1 : -1));
    const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    const pageNo = Math.min(q.page, pages);
    return { all: list, rows: list.slice((pageNo - 1) * PAGE_SIZE, pageNo * PAGE_SIZE), meta: { ...q, page: pageNo, pages, total: list.length } };
  }

  function validateClaim(body: Record<string, unknown>, partial = false): { ok: true; value: Partial<Claim> } | { ok: false; errors: Record<string, string> } {
    const errors: Record<string, string> = {};
    const out: Partial<Claim> = {};
    const has = (k: string) => body[k] !== undefined;
    if (!partial || has('title')) { const t = String(body.title ?? '').trim(); if (!t || t.length > 120) errors.title = 'Title is required (max 120 characters)'; else out.title = t; }
    if (!partial || has('category')) { const c = String(body.category ?? ''); if (!(CATEGORIES as readonly string[]).includes(c)) errors.category = 'Choose a category'; else out.category = c as Category; }
    if (!partial || has('currency')) { const c = String(body.currency ?? 'USD'); if (!(c in CURRENCIES)) errors.currency = 'Unsupported currency'; else out.currency = c; }
    if (!partial || has('amount')) {
      const a = Number(body.amount);
      if (!Number.isFinite(a) || (!BUGS && a <= 0) || a > 1_000_000 || Math.round(a * 100) !== a * 100) errors.amount = 'Amount must be a positive number with at most 2 decimals';
      else out.amount = a;
    }
    if (!partial || has('spentOn')) {
      const d = String(body.spentOn ?? '');
      const t = Date.parse(d + 'T00:00:00Z');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(t)) errors.spentOn = 'Date is required (YYYY-MM-DD)';
      else if (t > Date.now()) errors.spentOn = 'Date cannot be in the future';
      else if (t < Date.now() - 90 * 86_400_000) errors.spentOn = 'Claims must be filed within 90 days';
      else out.spentOn = d;
    }
    if (!partial || has('description')) { const s = String(body.description ?? '').trim(); if (!s || s.length > 1000) errors.description = 'Business purpose is required (max 1000 characters)'; else out.description = s; }
    if (has('receipt') && body.receipt) {
      const r = body.receipt as { name?: string; size?: number; type?: string };
      if (!r.name || !['application/pdf', 'image/png', 'image/jpeg'].includes(String(r.type)) || !(Number(r.size) > 0) || Number(r.size) > 5 * 1024 * 1024) errors.receipt = 'Receipt must be a PDF, PNG or JPEG up to 5 MB';
      else out.receipt = { name: String(r.name).slice(0, 120), size: Number(r.size), type: String(r.type) };
    }
    return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value: out };
  }

  /** Business rules checked on submit (not on draft save). */
  function submitProblems(c: Claim): string | undefined {
    if (c.amountUsd > RECEIPT_REQUIRED_OVER_USD && !c.receipt) return `A receipt is required for claims over $${RECEIPT_REQUIRED_OVER_USD}`;
    if (c.amountUsd > CATEGORY_LIMIT_USD[c.category]) return `Exceeds the ${c.category} limit of $${CATEGORY_LIMIT_USD[c.category]}`;
    return undefined;
  }

  function transition(u: v.WpUser, c: Claim, to: ClaimStatus, note?: string): { status: number; error?: string } {
    const actor = TRANSITIONS[c.status][to];
    if (!actor) return { status: 409, error: `Cannot move a ${c.status} claim to ${to}` };
    if (actor !== 'owner' && c.owner === u.email) return { status: 403, error: 'Four-eyes rule: you cannot approve your own claim' };
    if (actor === 'owner' && c.owner !== u.email) return { status: 403, error: 'Only the claimant can do this' };
    if (actor === 'manager' && !(u.role === 'manager' && managerOf(c.owner) === u.email) && u.role !== 'finance') return { status: 403, error: "Only the claimant's manager can decide" };
    if (actor === 'finance' && u.role !== 'finance') return { status: 403, error: 'Only finance can reimburse' };
    if (to === 'rejected' && !note?.trim()) return { status: 422, error: 'A reason is required to reject' };
    if (to === 'submitted') { const p = submitProblems(c); if (p) return { status: 422, error: p }; }
    const at = new Date().toISOString();
    c.status = to; c.version++; c.updatedAt = at;
    if (to === 'approved' || to === 'rejected') { c.approver = u.email; c.decisionNote = note?.trim() || undefined; }
    c.audit.push({ at, by: u.email, action: to === 'draft' ? 'withdrawn' : to, note: note?.trim() || undefined });
    const link = `/workplace/expenses/${c.id}`;
    if (to === 'submitted') { const m = managerOf(c.owner); if (m) notify(m, `${c.owner} submitted ${c.id} (${c.title}) for approval`, link); }
    if (to === 'approved') { notify(c.owner, `${c.id} was approved`, link); notify('admin@testforge.dev', `${c.id} is ready to reimburse`, link); }
    if (to === 'rejected') notify(c.owner, `${c.id} was rejected: ${note}`, link);
    if (to === 'reimbursed') notify(c.owner, `${c.id} was reimbursed`, link);
    return { status: 200 };
  }

  // ── rate limiting (per session, writes only) ──────────────────────
  // Keyed by session, like a per-token API quota: one client's burst does not lock out the same user's other sessions.
  const hits = new Map<string, number[]>();
  const limit = (perMin: number) => (req: Request, res: Response, next: NextFunction) => {
    const key = `${cookie(req, 'tf_session') ?? me(req).email}:${req.baseUrl}${req.route?.path ?? req.path}`;
    const now = Date.now();
    const list = (hits.get(key) ?? []).filter((t) => t > now - 60_000);
    if (list.length >= perMin) { res.setHeader('Retry-After', String(Math.ceil((list[0] + 60_000 - now) / 1000))); return res.status(429).json({ error: 'Too many requests' }); }
    list.push(now); hits.set(key, list); next();
  };

  // ── HTML ──────────────────────────────────────────────────────────
  const html = express.Router();
  html.get('/', need(), (req, res) => {
    const u = me(req);
    const mine = [...claims.values()].filter((c) => c.owner === u.email);
    const since = Date.now() - 90 * 86_400_000;
    const byCategory: Record<string, number> = {};
    for (const c of claims.values()) if (visible(u, c) && Date.parse(c.spentOn) >= since && c.status !== 'rejected') byCategory[c.category] = (byCategory[c.category] ?? 0) + c.amountUsd;
    const pendingApprovals = [...claims.values()].filter((c) => c.status === 'submitted' && managerOf(c.owner) === u.email).length;
    const toReimburse = [...claims.values()].filter((c) => c.status === 'approved').length;
    page(req, res, 'Dashboard', v.dashboard(lang(req), u, { mine, pendingApprovals, toReimburse, byCategory, leaveBalance: employees.get(u.email)?.leaveBalance ?? 0 }, BUGS));
  });
  html.get('/expenses', need(), (req, res) => {
    const scope = req.query.scope === 'all' && me(req).role !== 'employee' ? 'all' : 'mine';
    try { const r = query(me(req), scope, req.query); page(req, res, 'Expenses', v.expensesPage(lang(req), r.rows, r.meta, scope, BUGS)); }
    catch (e) { page(req, res, 'Error', `<h1>Something went wrong</h1><pre>${(e as Error).stack}</pre>`, 500); }
  });
  html.get('/expenses/new', need(), (req, res) => page(req, res, 'New claim', v.newClaimWizard(new Date().toISOString().slice(0, 10))));
  html.get('/expenses/:id', need(), (req, res) => {
    const u = me(req);
    const c = claims.get(req.params.id);
    if (!c || !visible(u, c)) return page(req, res, 'Not found', '<h1>Claim not found</h1>', 404);
    const isMgr = (u.role === 'manager' && managerOf(c.owner) === u.email) || u.role === 'finance';
    page(req, res, c.id, v.claimDetail(lang(req), c, {
      submit: c.status === 'draft' && c.owner === u.email,
      withdraw: c.status === 'submitted' && c.owner === u.email,
      approve: c.status === 'submitted' && isMgr && c.owner !== u.email,
      reimburse: c.status === 'approved' && u.role === 'finance' && c.owner !== u.email,
    }));
  });
  html.get('/approvals', need('manager', 'finance'), async (req, res) => {
    if (BUGS) await sleep(3500); // seeded bug: slow page
    const u = me(req);
    const list = u.role === 'finance'
      ? [...claims.values()].filter((c) => c.status === 'approved' && c.owner !== u.email)
      : [...claims.values()].filter((c) => c.status === 'submitted' && managerOf(c.owner) === u.email);
    page(req, res, 'Approvals', v.approvalsPage(lang(req), list, u.role));
  });
  html.get('/leave', need(), (req, res) => {
    const u = me(req);
    const mine = [...leaves.values()].filter((l) => l.owner === u.email);
    const team = [...leaves.values()].filter((l) => managerOf(l.owner) === u.email);
    page(req, res, 'Leave', v.leavePage(lang(req), mine, team, employees.get(u.email)?.leaveBalance ?? 0, u.role !== 'employee'));
  });
  html.get('/people', need(), (req, res) => {
    const q = String(req.query.q ?? '').trim();
    const dept = String(req.query.dept ?? '');
    const all = [...employees.values()].filter((e) => (!dept || e.department === dept) && (!q || `${e.name} ${e.title} ${e.location}`.toLowerCase().includes(q.toLowerCase())));
    const pages = Math.max(1, Math.ceil(all.length / 12));
    const p = Math.min(pages, Math.max(1, Number(req.query.page) || 1));
    // Seeded bug: People search echoes the query unescaped and this page ships a relaxed CSP.
    if (BUGS) res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; img-src * data:; style-src 'self'");
    page(req, res, 'People', v.peoplePage(all.slice((p - 1) * 12, p * 12), q, dept, p, pages, all.length, BUGS));
  });
  html.get('/people/:id', need(), (req, res) => {
    const e = [...employees.values()].find((x) => x.id === req.params.id);
    if (!e) return page(req, res, 'Not found', '<h1>Person not found</h1>', 404);
    page(req, res, e.name, v.personPage(e, e.email === me(req).email));
  });
  html.get('/reports', need(), (req, res) => page(req, res, 'Reports', v.reportsPage([...jobs.values()].filter((j) => j.owner === me(req).email).slice(-5).reverse())));
  html.get('/notifications', need(), (req, res) => {
    const u = me(req);
    const list = notices.filter((n) => n.to === u.email).slice().reverse();
    const out = v.noticesPage(list, lang(req));
    for (const n of list) n.read = true;
    page(req, res, 'Notifications', out);
  });

  // ── REST ──────────────────────────────────────────────────────────
  const api = express.Router();
  api.get('/me', need(), (req, res) => res.json({ ...me(req), employee: employees.get(me(req).email) ?? null }));
  api.get('/meta', (_req, res) => res.json({ categories: CATEGORIES, currencies: CURRENCIES, receiptRequiredOverUsd: RECEIPT_REQUIRED_OVER_USD, categoryLimitsUsd: CATEGORY_LIMIT_USD, seededBugs: BUGS }));

  api.get('/expenses', need(), (req, res) => {
    try { const r = query(me(req), req.query.scope === 'all' ? 'all' : 'mine', req.query); res.json({ items: r.rows, ...r.meta }); }
    catch (e) { res.status(500).json({ error: (e as Error).message }); }
  });
  api.get('/expenses.csv', need(), (req, res) => {
    const r = query(me(req), req.query.scope === 'all' && me(req).role !== 'employee' ? 'all' : 'mine', req.query);
    const cell = (s: unknown) => { const t = String(s ?? ''); const safe = /^[=+\-@\t\r]/.test(t) ? `'${t}` : t; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
    res.type('text/csv').setHeader('Content-Disposition', 'attachment; filename="expenses.csv"');
    res.send(['id,owner,title,category,spentOn,amount,currency,amountUsd,status', ...r.all.map((c) => [c.id, c.owner, c.title, c.category, c.spentOn, c.amount, c.currency, c.amountUsd, c.status].map(cell).join(','))].join('\n') + '\n');
  });
  api.get('/expenses/:id', need(), (req, res) => {
    const c = claims.get(req.params.id);
    if (!c || !visible(me(req), c)) return res.status(404).json({ error: 'not_found' });
    res.setHeader('ETag', `"${c.version}"`).json(c);
  });
  api.post('/expenses', need(), limit(30), (req, res) => {
    const u = me(req);
    const key = req.get('Idempotency-Key');
    if (key) {
      if (!/^[\w-]{8,64}$/.test(key)) return res.status(400).json({ error: 'Invalid Idempotency-Key' });
      const prior = idempotency.get(`${u.email}:${key}`);
      if (prior && claims.get(prior)) return res.status(200).setHeader('Idempotent-Replay', 'true').json(claims.get(prior));
    }
    const r = validateClaim(req.body ?? {});
    if (!r.ok) return res.status(422).json({ error: 'Validation failed', fields: r.errors });
    const at = new Date().toISOString();
    const val = r.value;
    const c: Claim = {
      id: newId('EXP'), version: 1, owner: u.email, status: 'draft', createdAt: at, updatedAt: at, audit: [{ at, by: u.email, action: 'created' }],
      title: val.title!, category: val.category!, amount: val.amount!, currency: val.currency!, spentOn: val.spentOn!, description: val.description!, receipt: val.receipt,
      amountUsd: toUsd(val.amount!, val.currency!),
    };
    claims.set(c.id, c);
    if (key) idempotency.set(`${u.email}:${key}`, c.id);
    if (req.body?.submit) {
      const t = transition(u, c, 'submitted');
      if (t.error) return res.status(t.status).json({ error: t.error, claim: c });
    }
    res.status(201).setHeader('Location', `/api/workplace/expenses/${c.id}`).setHeader('ETag', `"${c.version}"`).json(c);
  });
  api.patch('/expenses/:id', need(), limit(60), (req, res) => {
    const u = me(req);
    const c = claims.get(req.params.id);
    if (!c || !visible(u, c)) return res.status(404).json({ error: 'not_found' });
    if (c.owner !== u.email) return res.status(403).json({ error: 'Only the claimant can edit' });
    if (c.status !== 'draft') return res.status(409).json({ error: `A ${c.status} claim cannot be edited` });
    const ifMatch = req.get('If-Match');
    if (!ifMatch) return res.status(428).json({ error: 'If-Match header required' });
    if (ifMatch.replace(/"/g, '') !== String(c.version)) return res.status(412).json({ error: 'Claim was changed by someone else', version: c.version });
    const r = validateClaim(req.body ?? {}, true);
    if (!r.ok) return res.status(422).json({ error: 'Validation failed', fields: r.errors });
    Object.assign(c, r.value);
    c.amountUsd = toUsd(c.amount, c.currency);
    c.version++; c.updatedAt = new Date().toISOString();
    c.audit.push({ at: c.updatedAt, by: u.email, action: 'edited' });
    res.setHeader('ETag', `"${c.version}"`).json(c);
  });
  api.post('/expenses/:id/transition', need(), limit(60), (req, res) => {
    const c = claims.get(req.params.id);
    if (!c || !visible(me(req), c)) return res.status(404).json({ error: 'not_found' });
    const to = String(req.body?.to ?? '') as ClaimStatus;
    if (!(to in TRANSITIONS)) return res.status(422).json({ error: 'Unknown status' });
    const t = transition(me(req), c, to, req.body?.note);
    if (t.error) return res.status(t.status).json({ error: t.error });
    res.json(c);
  });
  api.post('/expenses/bulk', need('manager', 'finance'), limit(20), (req, res) => {
    const ids: unknown = req.body?.ids;
    const to = String(req.body?.to ?? '') as ClaimStatus;
    if (!Array.isArray(ids) || !ids.length || ids.length > 50) return res.status(422).json({ error: 'ids: 1-50 claim ids' });
    const results = ids.map((id) => {
      const c = claims.get(String(id));
      if (!c || !visible(me(req), c)) return { id, ok: false, error: 'not_found' };
      const t = transition(me(req), c, to, req.body?.note);
      return t.error ? { id, ok: false, error: t.error } : { id, ok: true };
    });
    res.status(results.every((r) => r.ok) ? 200 : 207).json({ results });
  });
  api.delete('/expenses/:id', need(), (req, res) => {
    const c = claims.get(req.params.id);
    if (!c || c.owner !== me(req).email) return res.status(404).json({ error: 'not_found' });
    if (c.status !== 'draft') return res.status(409).json({ error: 'Only drafts can be deleted' });
    claims.delete(c.id);
    res.status(204).end();
  });

  api.post('/leave', need(), limit(20), (req, res) => {
    const u = me(req);
    const from = String(req.body?.from ?? ''); const to = String(req.body?.to ?? '');
    const type = ['annual', 'sick', 'unpaid'].includes(req.body?.type) ? req.body.type : 'annual';
    const days = businessDays(from, to);
    if (!days) return res.status(422).json({ error: 'Choose a valid date range with at least one working day' });
    if (Date.parse(from) < Date.now() - 86_400_000 && type !== 'sick') return res.status(422).json({ error: 'Annual and unpaid leave cannot start in the past' });
    const emp = employees.get(u.email);
    if (type === 'annual' && emp && days > emp.leaveBalance) return res.status(422).json({ error: `Only ${emp.leaveBalance} days left` });
    const overlap = [...leaves.values()].some((l) => l.owner === u.email && l.status !== 'rejected' && !(to < l.from || from > l.to));
    if (overlap) return res.status(409).json({ error: 'Overlaps an existing request' });
    const l = { id: newId('LV'), owner: u.email, from, to, days, type, status: 'pending' as const, reason: String(req.body?.reason ?? '').slice(0, 200), createdAt: new Date().toISOString() };
    leaves.set(l.id, l);
    const m = managerOf(u.email); if (m) notify(m, `${u.email} requested ${days} day(s) of ${type} leave`, '/workplace/leave');
    res.status(201).json(l);
  });
  api.post('/leave/:id/decision', need('manager', 'finance'), (req, res) => {
    const l = leaves.get(req.params.id);
    if (!l || (managerOf(l.owner) !== me(req).email && me(req).role !== 'finance')) return res.status(404).json({ error: 'not_found' });
    if (l.owner === me(req).email) return res.status(403).json({ error: 'You cannot decide your own leave' });
    if (l.status !== 'pending') return res.status(409).json({ error: `Already ${l.status}` });
    const d = req.body?.decision;
    if (d !== 'approved' && d !== 'rejected') return res.status(422).json({ error: 'decision is approved or rejected' });
    l.status = d;
    const emp = employees.get(l.owner);
    if (d === 'approved' && l.type === 'annual' && emp) emp.leaveBalance -= l.days;
    notify(l.owner, `Your leave ${l.from} → ${l.to} was ${d}`, '/workplace/leave');
    res.json(l);
  });
  api.get('/leave/days', (req, res) => res.json({ days: businessDays(String(req.query.from ?? ''), String(req.query.to ?? '')) }));

  api.get('/people', need(), (req, res) => {
    const q = String(req.query.q ?? '').toLowerCase();
    res.json([...employees.values()].filter((e) => !q || e.name.toLowerCase().includes(q)).slice(0, 20).map(({ id, name, title, department, location }) => ({ id, name, title, department, location })));
  });
  api.patch('/people/me', need(), (req, res) => {
    const e = employees.get(me(req).email);
    if (!e) return res.status(404).json({ error: 'not_found' });
    const phone = String(req.body?.phone ?? '');
    if (!/^\+?[0-9 ()-]{7,20}$/.test(phone)) return res.status(422).json({ error: 'Enter a valid phone number' });
    e.phone = phone;
    res.json({ phone });
  });

  api.post('/reports', need(), limit(5), (req, res) => {
    const j = { id: newId('JOB'), owner: me(req).email, kind: 'monthly-report' as const, status: 'queued' as const, progress: 0, createdAt: new Date().toISOString() };
    jobs.set(j.id, j);
    (async () => {
      const job = jobs.get(j.id)!;
      job.status = 'running';
      for (let p = 20; p <= 100; p += 20) { await sleep(400); job.progress = p; }
      const rows = [...claims.values()].filter((c) => visible(who(req) ?? { email: j.owner, name: '', role: 'employee' }, c));
      job.result = `Monthly expense report\nclaims=${rows.length}\ntotalUsd=${rows.reduce((t, c) => t + c.amountUsd, 0).toFixed(2)}\n`;
      job.status = 'done';
    })();
    res.status(202).setHeader('Location', `/api/workplace/reports/${j.id}`).json(j);
  });
  api.get('/reports/:id', need(), (req, res) => {
    const j = jobs.get(req.params.id);
    if (!j || j.owner !== me(req).email) return res.status(404).json({ error: 'not_found' });
    res.json({ ...j, result: undefined, downloadUrl: j.status === 'done' ? `/api/workplace/reports/${j.id}/download` : undefined });
  });
  api.get('/reports/:id/download', need(), (req, res) => {
    const j = jobs.get(req.params.id);
    if (!j || j.owner !== me(req).email || j.status !== 'done') return res.status(404).json({ error: 'not_found' });
    res.type('text/plain').setHeader('Content-Disposition', `attachment; filename="${j.id}.txt"`).send(j.result);
  });
  api.get('/notifications', need(), (req, res) => res.json({ unread: unread(me(req).email), items: notices.filter((n) => n.to === me(req).email).slice(-20).reverse() }));

  return { html, api, usersSeeded: users.size };
}
