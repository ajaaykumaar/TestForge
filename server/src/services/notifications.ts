/**
 * Notifications: an inbox per user (the header bell) and optional email.
 *
 * A notice goes to the admins (device profiles, discovered devices, system events) or to named users (a run
 * they started finished, an agent failed, a defect / story / test cycle was assigned to them, a performance
 * test or security scan failed, a cycle was signed off). Notices that belong to a project are only shown to
 * users who can open that project, checked when the inbox is read.
 *
 * Each user chooses, per kind, whether a notice appears in the bell and whether it is also emailed
 * (notify-prefs.json). Email needs the "email" integration (SMTP) and an address on the user's account.
 */
import { randomBytes } from 'node:crypto';
import { config } from '../config';
import { hub } from '../lib/hub';
import { JsonStore } from '../lib/json-store';
import type { Principal } from '../lib/security';
import { notifyAdminsInChat } from './chat';
import { mailer } from './mailer';
import { users, type UserRecord } from './users';

export const NOTICE_KINDS = {
  run: 'Runs I started',
  agent: 'QA agent failures',
  defect: 'Defects assigned to me',
  story: 'Stories assigned to me',
  cycle: 'Test cycles assigned to me',
  signoff: 'Test cycle sign-off',
  perf: 'Performance test failures',
  security: 'Security scan failures',
  api: 'API collection failures',
  device: 'Devices (admins)',
  system: 'System (admins)',
} as const;
export type NoticeKind = keyof typeof NOTICE_KINDS;
const KIND_IDS = Object.keys(NOTICE_KINDS) as NoticeKind[];
const EMAIL_BY_DEFAULT: NoticeKind[] = ['agent', 'defect', 'story', 'cycle', 'signoff'];

export interface Notice {
  id: string; at: string; kind: NoticeKind; title: string; body: string; link?: string;
  projectId?: string;
  /** 'admins', or user ids. Notices from before per-user delivery have no `to` and mean 'admins'. */
  to?: 'admins' | string[];
  /** User ids (or names for principals without an account) that have read it. */
  readBy: string[];
}
/** @deprecated kept for imports from before per-user notices */
export type AdminNotice = Notice;

export interface NotifyPrefs { inApp: Record<NoticeKind, boolean>; email: Record<NoticeKind, boolean> }

const store = new JsonStore<{ notices: Notice[] }>('notifications.json', () => ({ notices: [] }));
const prefStore = new JsonStore<{ users: Record<string, Partial<NotifyPrefs>> }>('notify-prefs.json', () => ({ users: {} }));
const MAX_NOTICES = 2000;

const keyOf = (p: Principal | null) => p?.id ?? p?.name ?? 'local';
const isAdmin = (p: Principal | null) => !p || p.role === 'admin';

export function defaultPrefs(): NotifyPrefs {
  return {
    inApp: Object.fromEntries(KIND_IDS.map((k) => [k, true])) as NotifyPrefs['inApp'],
    email: Object.fromEntries(KIND_IDS.map((k) => [k, EMAIL_BY_DEFAULT.includes(k)])) as NotifyPrefs['email'],
  };
}
function prefsOf(userKey: string): NotifyPrefs {
  const d = defaultPrefs();
  const s = prefStore.get().users[userKey];
  if (!s) return d;
  for (const k of KIND_IDS) {
    if (typeof s.inApp?.[k] === 'boolean') d.inApp[k] = s.inApp[k];
    if (typeof s.email?.[k] === 'boolean') d.email[k] = s.email[k];
  }
  return d;
}

/** Is this notice addressed to this principal (ignoring preferences)? */
function addressedTo(n: Notice, p: Principal | null) {
  const to = n.to ?? 'admins';
  const mine = to === 'admins' ? isAdmin(p) : to.includes(keyOf(p));
  if (!mine) return false;
  if (n.projectId && p && !users.canAccess(p, n.projectId)) return false;
  return true;
}
function visible(n: Notice, p: Principal | null, prefs: NotifyPrefs) {
  return addressedTo(n, p) && prefs.inApp[n.kind] !== false;
}

/** Enabled accounts for user names / usernames / ids as recorded on runs, agents and defects. */
export function resolveUsers(who: (string | undefined | null)[]): UserRecord[] {
  const out = new Map<string, UserRecord>();
  for (const raw of who) {
    const w = String(raw ?? '').trim();
    if (!w) continue;
    const l = w.toLowerCase();
    const all = users.list();
    const hit = all.find((u) => u.id === w) ?? all.find((u) => u.username === l) ?? all.find((u) => u.name.toLowerCase() === l)
      ?? all.find((u) => !!u.email && u.email.toLowerCase() === l);
    const rec = hit && users.get(hit.id);
    if (rec && !rec.disabled) out.set(rec.id, rec);
  }
  return [...out.values()];
}

function principalOf(u: UserRecord): Principal { return { id: u.id, name: u.name, role: u.role }; }

export interface EmailStatus { at: string; to: number; ok: boolean; error?: string }
let lastEmail: EmailStatus | undefined;

async function emailNotice(n: Notice, recipients: UserRecord[]) {
  if (!mailer.configured()) return;
  const addrs = recipients.filter((u) => u.email && prefsOf(u.id).email[n.kind]).map((u) => u.email);
  if (!addrs.length) return;
  const base = config.publicUrl;
  const link = n.link ? (base ? `${base}/${n.link.replace(/^\/+/, '')}` : n.link) : '';
  const text = `${n.body}\n${link ? `\nOpen in TestForge: ${link}\n` : ''}\n—\nYou get this email because of your TestForge notification settings (Settings › Notifications).`;
  // One message per recipient: addresses are never disclosed to each other.
  for (const a of addrs) {
    try { await mailer.send([a], `[TestForge] ${n.title}`, text); lastEmail = { at: new Date().toISOString(), to: 1, ok: true }; }
    catch (e) { lastEmail = { at: new Date().toISOString(), to: 1, ok: false, error: (e as Error).message }; console.warn(`[email] ${n.title}: ${(e as Error).message}`); }
  }
}

export interface NotifyInput {
  kind: NoticeKind; title: string; body: string; link?: string; projectId?: string;
  /** 'admins' (default) or users by id, username, display name or email. */
  to?: 'admins' | (string | undefined | null)[];
  /** Do not notify this person about their own action (id, username or display name). */
  except?: string;
}

export const notifications = {
  kinds: () => KIND_IDS.map((id) => ({ id, label: NOTICE_KINDS[id], emailByDefault: EMAIL_BY_DEFAULT.includes(id) })),

  list(p: Principal | null, limit = 50) {
    const key = keyOf(p);
    const prefs = prefsOf(key);
    return store.get().notices.filter((n) => visible(n, p, prefs)).slice(-limit).reverse()
      .map(({ readBy, to: _to, ...n }) => ({ ...n, read: readBy.includes(key) }));
  },
  unread(p: Principal | null) {
    const key = keyOf(p);
    const prefs = prefsOf(key);
    return store.get().notices.filter((n) => visible(n, p, prefs) && !n.readBy.includes(key)).length;
  },
  markRead(p: Principal | null, ids?: string[]) {
    const key = keyOf(p);
    store.update((d) => { for (const n of d.notices) if ((!ids || ids.includes(n.id)) && addressedTo(n, p) && !n.readBy.includes(key)) n.readBy.push(key); });
    return { unread: notifications.unread(p) };
  },

  prefs: (p: Principal | null) => prefsOf(keyOf(p)),
  setPrefs(p: Principal | null, input: unknown) {
    const key = keyOf(p);
    const cur = prefsOf(key);
    const src = (input ?? {}) as Partial<Record<'inApp' | 'email', Record<string, unknown>>>;
    for (const k of KIND_IDS) {
      if (typeof src.inApp?.[k] === 'boolean') cur.inApp[k] = src.inApp[k] as boolean;
      if (typeof src.email?.[k] === 'boolean') cur.email[k] = src.email[k] as boolean;
    }
    prefStore.update((d) => { d.users[key] = cur; });
    return cur;
  },
  emailStatus: () => ({ configured: mailer.configured(), last: lastEmail }),

  /** Records a notice, tells the recipients' open browsers, and emails those who asked for it. */
  async notify(input: NotifyInput): Promise<Notice | undefined> {
    const toAdmins = !input.to || input.to === 'admins';
    let recipients = toAdmins ? users.list().filter((u) => u.role === 'admin' && !u.disabled).map((u) => users.get(u.id)!) : resolveUsers(input.to as string[]);
    if (input.except) { const ex = resolveUsers([input.except]).map((u) => u.id); recipients = recipients.filter((u) => !ex.includes(u.id)); }
    if (input.projectId) recipients = recipients.filter((u) => users.canAccess(principalOf(u), input.projectId!));
    if (!toAdmins && !recipients.length) return undefined;
    const n: Notice = {
      id: 'ntf_' + randomBytes(5).toString('hex'), at: new Date().toISOString(), kind: input.kind,
      title: input.title.slice(0, 200), body: input.body.slice(0, 4000), ...(input.link ? { link: input.link } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      to: toAdmins ? 'admins' : recipients.map((u) => u.id), readBy: [],
    };
    store.update((d) => { d.notices.push(n); d.notices = d.notices.slice(-MAX_NOTICES); });
    hub.where({ type: 'notification:new', id: n.id, kind: n.kind }, (c) => addressedTo(n, c?.principal as Principal | null ?? null));
    void emailNotice(n, recipients).catch(() => undefined);
    return n;
  },

  /** Admin inbox notice, also forwarded to chat channels subscribed to the "device" event. */
  async push(input: { kind: 'device' | 'system'; title: string; body: string; link?: string }) {
    const n = await notifications.notify({ ...input, to: 'admins' });
    console.log(`[admin] ${input.title}`);
    await notifyAdminsInChat({ title: input.title, body: input.body, link: input.link }).catch(() => []);
    return n!;
  },

  /** Fire-and-forget form for event hooks: a notification problem never fails the action that caused it. */
  send(input: NotifyInput) { void notifications.notify(input).catch((e) => console.warn(`[notify] ${(e as Error).message}`)); },
};
