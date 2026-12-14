/**
 * Acme Workplace: an enterprise expense, approval, people and leave portal (in-memory).
 * Domain rules here are what the sample specs verify: state machine, four-eyes approval, receipt
 * threshold, currency conversion, leave business-day maths, optimistic locking and idempotency.
 */
import { randomBytes } from 'node:crypto';

export type ClaimStatus = 'draft' | 'submitted' | 'approved' | 'rejected' | 'reimbursed';
export const CATEGORIES = ['travel', 'meals', 'lodging', 'software', 'equipment', 'training'] as const;
export type Category = (typeof CATEGORIES)[number];
export const CURRENCIES: Record<string, number> = { USD: 1, EUR: 1.08, GBP: 1.27, INR: 0.012, JPY: 0.0067 }; // → USD
export const RECEIPT_REQUIRED_OVER_USD = 75;
export const CATEGORY_LIMIT_USD: Record<Category, number> = { travel: 5000, meals: 150, lodging: 2500, software: 2000, equipment: 3000, training: 4000 };

export interface Employee { id: string; email: string; name: string; title: string; department: string; managerEmail?: string; phone: string; location: string; leaveBalance: number }
export interface AuditEntry { at: string; by: string; action: string; note?: string }
export interface Claim {
  id: string; version: number; owner: string; title: string; category: Category; amount: number; currency: string; amountUsd: number;
  spentOn: string; description: string; receipt?: { name: string; size: number; type: string }; status: ClaimStatus;
  approver?: string; decisionNote?: string; createdAt: string; updatedAt: string; audit: AuditEntry[];
}
export interface LeaveRequest { id: string; owner: string; from: string; to: string; days: number; type: 'annual' | 'sick' | 'unpaid'; status: 'pending' | 'approved' | 'rejected'; reason: string; createdAt: string }
export interface Notice { id: string; to: string; text: string; link: string; at: string; read: boolean }
export interface Job { id: string; owner: string; kind: 'monthly-report'; status: 'queued' | 'running' | 'done' | 'failed'; progress: number; createdAt: string; result?: string }

export const employees = new Map<string, Employee>();
export const claims = new Map<string, Claim>();
export const leaves = new Map<string, LeaveRequest>();
export const notices: Notice[] = [];
export const jobs = new Map<string, Job>();
export const idempotency = new Map<string, string>(); // `${user}:${key}` → claim id

const round = (n: number) => Math.round(n * 100) / 100;
export const toUsd = (amount: number, currency: string) => round(amount * (CURRENCIES[currency] ?? NaN));
export const newId = (p: string) => `${p}-${randomBytes(3).toString('hex').toUpperCase()}`;

/** Allowed transitions: who may move a claim from → to. */
export const TRANSITIONS: Record<ClaimStatus, Partial<Record<ClaimStatus, 'owner' | 'manager' | 'finance'>>> = {
  draft: { submitted: 'owner' },
  submitted: { approved: 'manager', rejected: 'manager', draft: 'owner' },
  approved: { reimbursed: 'finance', rejected: 'finance' },
  rejected: { draft: 'owner' },
  reimbursed: {},
};

/** Business days between two ISO dates, inclusive, excluding Saturdays and Sundays. */
export function businessDays(from: string, to: string): number {
  const a = new Date(from + 'T00:00:00Z');
  const b = new Date(to + 'T00:00:00Z');
  if (Number.isNaN(+a) || Number.isNaN(+b) || b < a) return 0;
  let n = 0;
  for (let d = new Date(a); d <= b; d.setUTCDate(d.getUTCDate() + 1)) if (d.getUTCDay() % 6 !== 0) n++;
  return n;
}

export function notify(to: string, text: string, link: string) {
  notices.push({ id: newId('N'), to, text, link, at: new Date().toISOString(), read: false });
  if (notices.length > 500) notices.splice(0, notices.length - 500);
}

export function seedWorkplace() {
  const people: Omit<Employee, 'id'>[] = [
    { email: 'admin@testforge.dev', name: 'Ada Admin', title: 'Finance Controller', department: 'Finance', phone: '+1 415 555 0100', location: 'San Francisco', leaveBalance: 22 },
    { email: 'manager@testforge.dev', name: 'Morgan Manager', title: 'Engineering Manager', department: 'Engineering', managerEmail: 'admin@testforge.dev', phone: '+1 415 555 0101', location: 'San Francisco', leaveBalance: 18 },
    { email: 'customer@testforge.dev', name: 'Casey Customer', title: 'QA Engineer', department: 'Engineering', managerEmail: 'manager@testforge.dev', phone: '+44 20 7946 0102', location: 'London', leaveBalance: 20 },
  ];
  const first = ['Priya', 'Jonas', 'Mei', 'Diego', 'Amara', 'Lukas', 'Sofia', 'Kenji', 'Fatima', 'Noah', 'Ines', 'Ravi', 'Chloe', 'Omar', 'Hana', 'Mateo', 'Zara', 'Felix', 'Aisha', 'Leo', 'Yuki', 'Elena', 'Kwame', 'Nina', 'Arjun', 'Lena', 'Tariq', 'Maya', 'Bruno', 'Ava'];
  const last = ['Sharma', 'Becker', 'Chen', 'Alvarez', 'Okafor', 'Schmidt', 'Rossi', 'Tanaka', 'Haddad', 'Wilson'];
  const depts = ['Engineering', 'Sales', 'Marketing', 'Finance', 'People', 'Support'];
  const cities = ['London', 'Berlin', 'Bengaluru', 'Tokyo', 'Austin', 'São Paulo'];
  first.forEach((f, i) => people.push({
    email: `${f.toLowerCase()}.${last[i % last.length].toLowerCase()}@acme.example`, name: `${f} ${last[i % last.length]}`,
    title: ['Engineer', 'Account Executive', 'Designer', 'Analyst', 'Recruiter', 'Support Specialist'][i % 6], department: depts[i % depts.length],
    managerEmail: 'manager@testforge.dev', phone: `+1 555 01${String(10 + i).padStart(2, '0')}`, location: cities[i % cities.length], leaveBalance: 10 + (i % 15),
  }));
  for (const p of people) { const id = newId('E'); employees.set(p.email, { ...p, id }); }

  const now = Date.now();
  const day = 86_400_000;
  const mk = (owner: string, title: string, category: Category, amount: number, currency: string, daysAgo: number, status: ClaimStatus) => {
    const at = new Date(now - daysAgo * day).toISOString();
    const c: Claim = {
      id: newId('EXP'), version: 1, owner, title, category, amount, currency, amountUsd: toUsd(amount, currency), spentOn: at.slice(0, 10),
      description: `${title} (seed)`, receipt: amount * (CURRENCIES[currency] ?? 1) > RECEIPT_REQUIRED_OVER_USD ? { name: 'receipt.pdf', size: 48213, type: 'application/pdf' } : undefined,
      status, approver: status !== 'draft' ? 'manager@testforge.dev' : undefined, createdAt: at, updatedAt: at, audit: [{ at, by: owner, action: 'created' }],
    };
    if (status !== 'draft') c.audit.push({ at, by: owner, action: 'submitted' });
    if (['approved', 'reimbursed'].includes(status)) c.audit.push({ at, by: 'manager@testforge.dev', action: 'approved' });
    if (status === 'reimbursed') c.audit.push({ at, by: 'admin@testforge.dev', action: 'reimbursed' });
    if (status === 'rejected') { c.audit.push({ at, by: 'manager@testforge.dev', action: 'rejected', note: 'Missing itemised receipt' }); c.decisionNote = 'Missing itemised receipt'; }
    claims.set(c.id, c);
  };
  const owners = ['customer@testforge.dev', ...[...employees.keys()].slice(3, 9)];
  const samples: [string, Category, number, string][] = [
    ['Flight to Berlin QA summit', 'travel', 420, 'EUR'], ['Team lunch', 'meals', 96.5, 'USD'], ['Hotel, 2 nights', 'lodging', 310, 'GBP'],
    ['Playwright training course', 'training', 899, 'USD'], ['USB-C hub for device lab', 'equipment', 59, 'USD'], ['Taxi to client site', 'travel', 1850, 'INR'],
    ['Figma seat (annual)', 'software', 144, 'USD'], ['Conference dinner', 'meals', 8400, 'JPY'],
  ];
  const statuses: ClaimStatus[] = ['submitted', 'approved', 'reimbursed', 'rejected', 'draft'];
  for (let i = 0; i < 36; i++) {
    const [t, c, a, cur] = samples[i % samples.length];
    mk(owners[i % owners.length], t, c, a, cur, 2 + i * 2, statuses[i % statuses.length]);
  }
  leaves.set('LV-SEED1', { id: 'LV-SEED1', owner: 'customer@testforge.dev', from: '2027-01-11', to: '2027-01-15', days: 5, type: 'annual', status: 'pending', reason: 'Family visit', createdAt: new Date().toISOString() });
}
