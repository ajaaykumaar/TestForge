/**
 * Email over SMTP for notifications. Settings live in the "email" integration (host, port, security, user, from);
 * the password is the secret SMTP_PASSWORD. Nothing is sent while the integration is disabled.
 * Security: 'tls' (implicit TLS, usually port 465), 'starttls' (upgrade required, usually 587; the default) or
 * 'none' (plain SMTP, for a relay on the same host or network only).
 */
import nodemailer, { type Transporter } from 'nodemailer';
import { integrations, secrets } from './settings';
import { runStep, type CheckStep } from '../lib/checks';

export type MailSecurity = 'tls' | 'starttls' | 'none';
export interface MailSettings { host: string; port: number; security: MailSecurity; username: string; from: string }
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

export function mailSettings(): (MailSettings & { enabled: boolean }) {
  const i = integrations.get('email');
  const s = i?.settings ?? {};
  return {
    enabled: !!i?.enabled, host: String(s.host ?? '').trim(), port: Number(s.port) || 587,
    security: (['tls', 'starttls', 'none'].includes(String(s.security)) ? s.security : 'starttls') as MailSecurity, username: String(s.username ?? '').trim(), from: String(s.from ?? '').trim(),
  };
}

let cached: { key: string; t: Transporter } | undefined;
function transport(s: MailSettings): Transporter {
  const pass = secrets.value('SMTP_PASSWORD');
  const key = JSON.stringify([s.host, s.port, s.security, s.username, pass]);
  if (cached?.key === key) return cached.t;
  cached?.t.close();
  const t = nodemailer.createTransport({
    host: s.host, port: s.port, secure: s.security === 'tls', requireTLS: s.security === 'starttls', ignoreTLS: s.security === 'none',
    ...(s.username ? { auth: { user: s.username, pass } } : {}),
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
  });
  cached = { key, t };
  return t;
}

export const mailer = {
  configured() { const s = mailSettings(); return s.enabled && !!s.host && !!s.from; },
  /** Sends one message; throws on a configuration or SMTP error. */
  async send(to: string[], subject: string, text: string, opts: { force?: boolean } = {}) {
    const s = mailSettings();
    if (!s.enabled && !opts.force) throw new Error('Email is turned off');
    if (!s.host) throw new Error('Set the SMTP host');
    if (!s.from) throw new Error('Set the From address');
    const rcpt = to.filter((a) => EMAIL_RE.test(a));
    if (!rcpt.length) throw new Error('No valid recipient address');
    const t = transport(s);
    const info = await t.sendMail({ from: s.from, to: rcpt, subject: subject.replace(/[\r\n]+/g, ' ').slice(0, 200), text });
    return { messageId: info.messageId, accepted: (info.accepted ?? []).map(String) };
  },
  /** Connects and signs in to the SMTP server without sending anything (Test connection). */
  async check(): Promise<CheckStep[]> {
    const s = mailSettings();
    const missing = [!s.host ? 'SMTP host missing' : '', !s.from ? 'From address missing' : !EMAIL_RE.test(s.from.replace(/^.*<([^>]+)>\s*$/, '$1')) ? 'From is not an email address' : '',
      s.username && !secrets.value('SMTP_PASSWORD') ? 'secret SMTP_PASSWORD missing' : ''].filter(Boolean);
    if (missing.length) return [{ label: 'Settings', level: 'fail', detail: missing.join('; ') }];
    const steps: CheckStep[] = [];
    await runStep(steps, `Connect to ${s.host}:${s.port}`, async () => {
      await transport(s).verify();
      return { detail: `${s.security === 'tls' ? 'TLS' : s.security === 'starttls' ? 'STARTTLS' : 'plain SMTP'}${s.username ? `, signed in as ${s.username}` : ''}` };
    });
    if (s.security === 'none') steps.push({ label: 'Encryption', level: 'warn', detail: 'Plain SMTP: only for a relay on this host or network' });
    if (!s.enabled) steps.push({ label: 'Email', level: 'warn', detail: 'Turned off: nothing is sent until it is turned on' });
    return steps;
  },
};
