/** Test cycles (exit criteria), test data sets, per-user notifications with email, and their permissions. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it, before, after } from 'node:test';
import { evaluateCycle, normaliseExit, runOutcomeToResult, DEFAULT_EXIT } from '../src/lib/cycles';

process.env.TF_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-rel-'));


const r = (status: 'passed' | 'failed' | 'blocked' | 'skipped') => ({ status, source: 'manual' as const, by: 'x', at: '2026-01-01T00:00:00Z' });

describe('test cycle exit criteria', () => {
  it('normalises criteria and clamps numbers', () => {
    assert.deepEqual(normaliseExit({}), DEFAULT_EXIT);
    const e = normaliseExit({ minPassRate: 140, maxOpenCritical: -9, maxOpenMajor: '3', allExecuted: false, noBlocked: 0 });
    assert.deepEqual(e, { minPassRate: 100, allExecuted: false, maxOpenCritical: -1, maxOpenMajor: 3, noBlocked: false });
    assert.equal(normaliseExit({ minPassRate: 'x' }, { ...DEFAULT_EXIT, minPassRate: 80 }).minPassRate, 80);
  });

  it('counts results, pass rate over executed cases, and open defects in scope', () => {
    const cycle = { tcIds: ['A-TC-1', 'A-TC-2', 'A-TC-3', 'A-TC-4'], results: { 'A-TC-1': r('passed'), 'A-TC-2': r('passed'), 'A-TC-3': r('failed') }, exit: DEFAULT_EXIT };
    const defects = [
      { severity: 'critical', status: 'open', tcIds: ['A-TC-3'] },
      { severity: 'critical', status: 'closed', tcIds: ['A-TC-3'] },
      { severity: 'major', status: 'open', tcIds: ['OTHER-TC-9'] },
    ];
    const ev = evaluateCycle(cycle, defects);
    assert.deepEqual(ev.counts, { total: 4, passed: 2, failed: 1, blocked: 0, skipped: 0, untested: 1 });
    assert.equal(ev.passRate, 66.7);
    assert.deepEqual(ev.openDefects, { critical: 1, major: 0, minor: 0, trivial: 0 });
    assert.equal(ev.ready, false);
    assert.deepEqual(ev.checks.filter((c) => !c.ok).map((c) => c.id), ['minPassRate', 'allExecuted', 'maxOpenCritical']);
  });

  it('is ready when every criterion is met; -1 removes a defect limit; nothing executed is never ready', () => {
    const all = { 'A-TC-1': r('passed'), 'A-TC-2': r('passed') };
    const ev = evaluateCycle({ tcIds: ['A-TC-1', 'A-TC-2'], results: all, exit: normaliseExit({ maxOpenCritical: -1 }) }, [{ severity: 'critical', status: 'open', tcIds: ['A-TC-1'] }]);
    assert.equal(ev.ready, true);
    assert.ok(!ev.checks.some((c) => c.id === 'maxOpenCritical'));
    const none = evaluateCycle({ tcIds: ['A-TC-1'], results: {}, exit: normaliseExit({ allExecuted: false }) }, []);
    assert.equal(none.passRate, null);
    assert.equal(none.ready, false);
    assert.equal(evaluateCycle({ tcIds: ['A-TC-1'], results: { 'A-TC-1': r('blocked') }, exit: normaliseExit({ minPassRate: 0 }) }, []).checks.find((c) => c.id === 'noBlocked')!.ok, false);
  });

  it('maps run outcomes: flaky counts as passed', () => {
    assert.equal(runOutcomeToResult('flaky'), 'passed');
    assert.equal(runOutcomeToResult('skipped'), 'skipped');
    assert.equal(runOutcomeToResult('timedOut'), 'failed');
  });
});

describe('test data sets', () => {
  it('validates, encrypts secret columns, masks them and keeps them when the mask is saved back', async () => {
    const { testData } = await import('../src/services/testdata');
    const { environments } = await import('../src/services/settings');
    const env = environments.list()[0].id;
    assert.throws(() => testData.create('p1', { name: 'Bad Name', columns: ['a'] }, 'qa'), /lower case/);
    assert.throws(() => testData.create('p1', { name: 'x', columns: ['a', 'a'] }, 'qa'), /unique/);
    assert.throws(() => testData.create('p1', { name: 'x', columns: ['a'], variants: { nope: [['1']] } }, 'qa'), /Unknown environment/);
    const s = testData.create('p1', { name: 'users', columns: ['username', 'password'], secretColumns: ['password'], variants: { '*': [['alice', 'pw-any']], [env]: [['bob', 'pw-env'], ['carol', 'pw-2'], ['', '']] } }, 'qa');
    assert.equal(s.rows, 3, 'empty rows are dropped');
    assert.deepEqual(s.variants[env][0], ['bob', `••••••@${env}/0`]);
    const raw = fs.readFileSync(path.join(process.env.TF_DATA_DIR!, 'testdata-p1.json'), 'utf8');
    assert.ok(!raw.includes('pw-env'), 'secret is encrypted at rest');
    // Save the masked view back with one value edited: the untouched secret survives.
    testData.update('p1', s.id, { variants: { ...s.variants, [env]: [s.variants[env][0], ['carol', 'pw-new']] } }, 'qa');
    assert.deepEqual(testData.resolve('p1', env).users, [{ username: 'bob', password: 'pw-env' }, { username: 'carol', password: 'pw-new' }]);
    // Delete the first row: the remaining masked secret still points at its own stored value.
    const v2 = testData.get('p1', s.id).variants;
    testData.update('p1', s.id, { variants: { ...v2, [env]: [v2[env][1]] } }, 'qa');
    assert.deepEqual(testData.resolve('p1', env).users, [{ username: 'carol', password: 'pw-new' }]);
    // A forged reference to another column or a missing row yields nothing.
    testData.update('p1', s.id, { variants: { '*': [['mallory', '••••••@nowhere/9']] } }, 'qa');
    assert.deepEqual(testData.resolve('p1', 'x').users, [{ username: 'mallory', password: '' }]);
    const file = testData.writeRunFile('p1', env, 'run_abc');
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).sets.users[0].username, 'mallory', "no rows of its own left: the '*' rows");
    testData.removeRunFile('run_abc');
    assert.equal(fs.existsSync(file), false);
    assert.equal(testData.writeRunFile('empty-project', env, 'run_x'), '', 'no file without data sets');
  });
});

/** Minimal SMTP sink: records MAIL FROM / RCPT TO / DATA. */
function smtpSink() {
  const mails: { from: string; to: string[]; data: string }[] = [];
  const server = net.createServer((sock) => {
    let cur = { from: '', to: [] as string[], data: '' };
    let inData = false; let buf = '';
    sock.write('220 sink ESMTP\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let i: number;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (inData) {
          if (line === '.') { inData = false; mails.push(cur); cur = { from: '', to: [], data: '' }; sock.write('250 OK queued\r\n'); }
          else cur.data += line + '\n';
          continue;
        }
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250-sink\r\n250 8BITMIME\r\n');
        else if (cmd === 'MAIL') { cur.from = line; sock.write('250 OK\r\n'); }
        else if (cmd === 'RCPT') { cur.to.push(/<([^>]+)>/.exec(line)?.[1] ?? ''); sock.write('250 OK\r\n'); }
        else if (cmd === 'DATA') { inData = true; sock.write('354 go\r\n'); }
        else if (cmd === 'QUIT') { sock.end('221 bye\r\n'); }
        else sock.write('250 OK\r\n');
      }
    });
  });
  return { mails, server };
}

describe('notifications', () => {
  const sink = smtpSink();
  let port = 0;
  before(async () => { await new Promise<void>((res) => sink.server.listen(0, '127.0.0.1', () => res())); port = (sink.server.address() as net.AddressInfo).port; });
  after(() => sink.server.close());

  it('delivers to the named users only, respects project access and preferences, and emails who asked', async () => {
    const { users } = await import('../src/services/users');
    const { notifications } = await import('../src/services/notifications');
    const { integrations } = await import('../src/services/settings');
    const pw = 'a-long-password-1';
    const admin = users.create({ username: 'boss', name: 'Boss', email: 'boss@example.com', role: 'admin', password: pw }, 't');
    const qa = users.create({ username: 'qa1', name: 'Quinn QA', email: 'qa1@example.com', role: 'runner', password: pw, projects: ['shop'] }, 't');
    const other = users.create({ username: 'qa2', name: 'Other QA', email: 'qa2@example.com', role: 'runner', password: pw, projects: ['crm'] }, 't');
    const P = (u: { id: string; name: string; role: 'admin' | 'runner' | 'viewer' }) => ({ id: u.id, name: u.name, role: u.role });

    integrations.update('email', { enabled: true, settings: { host: '127.0.0.1', port: String(port), security: 'none', from: 'TestForge <tf@example.com>' } });

    // By display name; project-scoped; QA2 has no access to "shop".
    const n = await notifications.notify({ kind: 'defect', projectId: 'shop', to: ['Quinn QA', 'qa2'], title: 'Defect assigned to you: SHOP-BUG-0001', body: 'Checkout fails' });
    assert.deepEqual(n!.to, [qa.id]);
    assert.equal(notifications.unread(P(qa)), 1);
    assert.equal(notifications.unread(P(other)), 0);
    assert.equal(notifications.unread(P(admin)), 0, 'admins do not see notices addressed to others');
    for (let i = 0; i < 50 && !sink.mails.length; i++) await new Promise((res) => setTimeout(res, 20));
    assert.equal(sink.mails.length, 1);
    assert.deepEqual(sink.mails[0].to, ['qa1@example.com']);
    assert.match(sink.mails[0].data, /Subject: \[TestForge\] Defect assigned to you: SHOP-BUG-0001/);

    // "except": no notice about your own action; nobody left → nothing stored.
    assert.equal(await notifications.notify({ kind: 'defect', to: ['qa1'], except: 'Quinn QA', title: 't', body: 'b' }), undefined);

    // Runs are not emailed by default; muting in-app hides the kind.
    await notifications.notify({ kind: 'run', projectId: 'shop', to: ['qa1'], title: 'Run finished', body: 'ok' });
    await new Promise((res) => setTimeout(res, 100));
    assert.equal(sink.mails.length, 1);
    assert.equal(notifications.unread(P(qa)), 2);
    notifications.setPrefs(P(qa), { inApp: { run: false }, email: { run: true, bogus: true } });
    assert.equal(notifications.unread(P(qa)), 1);
    assert.equal(notifications.prefs(P(qa)).email.run, true);
    assert.equal((notifications.prefs(P(qa)).email as Record<string, boolean>).bogus, undefined);

    // Admin inbox, then read state is per user.
    await notifications.notify({ kind: 'system', title: 'Disk almost full', body: '95%' });
    assert.equal(notifications.unread(P(admin)), 1);
    assert.equal(notifications.unread(P(qa)), 1);
    notifications.markRead(P(qa));
    assert.equal(notifications.unread(P(qa)), 0);
    assert.equal(notifications.unread(P(admin)), 1);
    assert.equal(notifications.list(P(qa)).every((x) => !('to' in x) && !('readBy' in x)), true, 'recipients are not exposed');
  });
});

describe('permissions', () => {
  it('lets everyone manage their own inbox, QA engineers run cycles and edit test data, and only admins sign off', async () => {
    const { requiredPermission } = await import('../src/lib/security');
    assert.equal(requiredPermission('GET', '/api/notifications'), 'view');
    assert.equal(requiredPermission('POST', '/api/notifications/read'), 'view');
    assert.equal(requiredPermission('PUT', '/api/notifications/prefs'), 'view');
    assert.equal(requiredPermission('POST', '/api/notifications/email/test'), 'admin');
    assert.equal(requiredPermission('POST', '/api/projects/shop/releases'), 'run');
    assert.equal(requiredPermission('DELETE', '/api/projects/shop/releases/rel_1'), 'admin');
    assert.equal(requiredPermission('POST', '/api/projects/shop/cycles'), 'run');
    assert.equal(requiredPermission('PUT', '/api/projects/shop/cycles/cyc_1/results/SHOP-TC-0001'), 'run');
    assert.equal(requiredPermission('POST', '/api/projects/shop/cycles/cyc_1/run'), 'run');
    assert.equal(requiredPermission('POST', '/api/projects/shop/cycles/cyc_1/signoff'), 'admin');
    assert.equal(requiredPermission('POST', '/api/projects/shop/cycles/cyc_1/reopen'), 'admin');
    assert.equal(requiredPermission('PUT', '/api/projects/shop/testdata/tds_1'), 'run');
  });
});
