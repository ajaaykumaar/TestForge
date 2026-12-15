/** Storage backends: JSON files (default) and PostgreSQL (tested on PGlite, an embedded Postgres). */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-store-'));
process.env.TF_DATA_DIR = DATA;
delete process.env.TF_DATABASE_URL;

const write = (name: string, v: unknown) => fs.writeFileSync(path.join(DATA, name), typeof v === 'string' ? v : JSON.stringify(v));

describe('PostgreSQL storage', () => {
  it('imports the JSON documents once, serves them, writes changes behind and survives a restart', async () => {
    const storage = await import('../src/lib/storage');
    const { JsonStore } = await import('../src/lib/json-store');
    write('users.json', { users: [{ id: 'u1', name: 'Ada' }] });
    write('sessions.json', [{ id: 'not-a-document' }]);
    write('broken.json', '{ nope');
    write('quarantine.json', { tests: [] });
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-pglite-'));
    const url = `pglite:${dbDir}`;

    const first = await storage.initStorage(url);
    assert.deepEqual(first, { kind: 'postgres', imported: 2 }, 'users.json and quarantine.json; sessions.json is not a document, broken.json is invalid');
    const users = new JsonStore<{ users: { id: string; name: string }[] }>('users.json', () => ({ users: [] }));
    assert.equal(users.get().users[0].name, 'Ada');
    users.update((d) => { d.users.push({ id: 'u2', name: 'Grace\u0000' }); });
    const fresh = new JsonStore<{ n: number }>('counter.json', () => ({ n: 1 }));
    fresh.update((d) => { d.n++; });
    // The quarantine list is mirrored to its file: the test process reads it from disk.
    const q = new JsonStore<{ tests: { testId: string }[] }>('quarantine.json', () => ({ tests: [] }));
    q.update((d) => { d.tests.push({ testId: 't1' }); });
    assert.equal(JSON.parse(fs.readFileSync(path.join(DATA, 'quarantine.json'), 'utf8')).tests[0].testId, 't1');
    assert.equal(await storage.flushStorage(), true);
    const st = storage.storageStatus();
    assert.equal(st.kind, 'postgres');
    assert.equal(fs.existsSync(path.join(DATA, 'counter.json')), false, 'documents are not written as files');
    assert.equal(await storage.closeStorage(), true);

    // The files change while the database is in use: the database stays the source of truth.
    write('users.json', { users: [] });
    const second = await storage.initStorage(url);
    assert.deepEqual(second, { kind: 'postgres', imported: 0 });
    const again = new JsonStore<{ users: { name: string }[] }>('users.json', () => ({ users: [] }));
    assert.deepEqual(again.get().users.map((u) => u.name), ['Ada', 'Grace'], 'NUL characters are dropped for jsonb');
    assert.equal(new JsonStore<{ n: number }>('counter.json', () => ({ n: 0 })).get().n, 2);
    await storage.closeStorage();

    // Export (rollback to files) and an explicit re-import with overwrite.
    const sql = await storage.connect(url);
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-export-'));
    const names = await storage.exportJson(sql, out);
    assert.deepEqual(names, ['counter.json', 'quarantine.json', 'users.json']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'users.json'), 'utf8')).users.length, 2);
    const keep = await storage.importJson(sql, DATA);
    assert.deepEqual(keep.imported, []);
    assert.ok(keep.skipped.includes('users.json'));
    assert.deepEqual(keep.failed.map((f) => f.name), ['broken.json']);
    const over = await storage.importJson(sql, DATA, true);
    assert.ok(over.imported.includes('users.json'));
    const { rows } = await sql.query("SELECT data FROM tf_documents WHERE name = 'users.json'");
    assert.deepEqual(rows[0].data, { users: [] });
    await sql.close?.();
  });

  it('keeps the newest value and retries when the database is unavailable', async () => {
    const { PostgresBackend } = await import('../src/lib/storage');
    const calls: string[] = [];
    let down = 2;
    const fake = { query: async (_t: string, p?: unknown[]) => { if (down-- > 0) throw new Error('connection refused'); calls.push(String(p?.[1])); return { rows: [] }; } };
    const b = new PostgresBackend(fake, 'fake');
    const err = console.error; console.error = () => {};
    try {
      b.write('a.json', { v: 1 });
      b.write('a.json', { v: 2 });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(b.status().pending, 1);
      assert.match(b.status().lastError!, /connection refused/);
      b.write('a.json', { v: 3 });
      assert.equal(await b.flush(5000), true);
    } finally { console.error = err; }
    assert.deepEqual(calls, ['{"v":3}'], 'only the newest value is written');
    assert.equal(b.status().lastError, undefined);
  });

  it('refuses to fall back to files when a database is configured but not opened', async () => {
    const storage = await import('../src/lib/storage');
    process.env.TF_DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
    try { assert.throws(() => storage.storageBackend(), /not initialised/); }
    finally { delete process.env.TF_DATABASE_URL; }
    await assert.rejects(storage.connect('mysql://x'), /must start with postgres/);
    assert.equal(storage.redactUrl('postgres://tf:s3cret@db:5432/tf'), 'postgres://tf:***@db:5432/tf');
  });

  it('uses JSON files by default', async () => {
    const storage = await import('../src/lib/storage');
    const { JsonStore } = await import('../src/lib/json-store');
    await storage.initStorage('');
    const s = new JsonStore<{ x: number }>('plain.json', () => ({ x: 1 }));
    s.update((d) => { d.x = 5; });
    assert.equal(JSON.parse(fs.readFileSync(path.join(DATA, 'plain.json'), 'utf8')).x, 5);
    assert.equal(storage.storageStatus().kind, 'json');
  });
});
