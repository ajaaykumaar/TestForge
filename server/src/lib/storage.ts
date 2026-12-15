/**
 * Where JsonStore documents live.
 *
 *  - JSON files in TF_DATA_DIR (default): one file per document, written atomically.
 *  - PostgreSQL when TF_DATABASE_URL is set: one row per document in tf_documents (name, data jsonb).
 *    All documents are read into memory at startup (initStorage, before any service module loads), so the
 *    stores keep their synchronous API. Writes go behind: the newest value of each document is upserted in
 *    order, retried on failure, and flushed on shutdown (flushStorage). One control-plane node per database.
 *    `pglite:memory` or `pglite:<dir>` uses an embedded Postgres (PGlite): for tests and trying it out.
 *
 * On the first start against an empty database, the JSON documents already in TF_DATA_DIR are imported once
 * (tf_meta.json_import records it); after that the database is the source of truth and the files are not read.
 * Files that are not documents stay in TF_DATA_DIR either way: run records and artifacts, reports, test plans,
 * sessions, the audit log.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config';

/** The part of pg.Pool / PGlite the store uses. */
export interface Sql {
  query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  end?(): Promise<void>;
  close?(): Promise<void>;
}

interface Backend {
  kind: 'json' | 'postgres';
  read(name: string): unknown | undefined;
  write(name: string, value: unknown): void;
}

/** Documents that other processes read from disk: kept as files in every mode. */
const MIRRORED = new Set(['quarantine.json']);
/** JSON files in TF_DATA_DIR that are not JsonStore documents. */
const NOT_DOCUMENTS = new Set(['sessions.json']);

const writeFile = (name: string, value: unknown) => {
  const file = path.join(DATA_DIR, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
};
const readFile = (name: string): unknown | undefined => {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8')); } catch { return undefined; }
};

const fileBackend: Backend = { kind: 'json', read: readFile, write: writeFile };

/** jsonb cannot hold U+0000; drop it from strings (it never carries meaning in these documents). */
const toJson = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'string' && x.includes('\u0000') ? x.replace(/\u0000/g, '') : x));

export class PostgresBackend implements Backend {
  kind = 'postgres' as const;
  private docs = new Map<string, unknown>();
  private pending = new Map<string, string>();
  private flushing: Promise<void> | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  lastError: string | undefined;
  lastWriteAt: number | undefined;

  constructor(readonly sql: Sql, readonly label: string) {}

  async load() {
    const { rows } = await this.sql.query('SELECT name, data FROM tf_documents');
    for (const r of rows) this.docs.set(String(r.name), typeof r.data === 'string' ? JSON.parse(r.data) : r.data);
  }
  read(name: string) {
    // The in-memory store object is the live value; hand out a copy of what was loaded so the two never alias.
    const v = this.docs.get(name);
    return v === undefined ? undefined : structuredClone(v);
  }
  write(name: string, value: unknown) {
    this.pending.set(name, toJson(value));
    if (MIRRORED.has(name)) writeFile(name, value);
    this.schedule();
  }
  private schedule() {
    if (this.flushing || this.retryTimer) return;
    this.flushing = new Promise<void>((resolve) => setImmediate(resolve)).then(() => this.drain()).finally(() => { this.flushing = null; });
  }
  private async drain() {
    while (this.pending.size) {
      const [name, json] = this.pending.entries().next().value as [string, string];
      this.pending.delete(name);
      try {
        await this.sql.query(
          'INSERT INTO tf_documents (name, data, updated_at) VALUES ($1, $2::jsonb, now()) ON CONFLICT (name) DO UPDATE SET data = EXCLUDED.data, updated_at = now()',
          [name, json],
        );
        this.lastWriteAt = Date.now();
        if (this.lastError) { console.log('[storage] database writes resumed'); this.lastError = undefined; }
      } catch (e) {
        // Keep the newest value: a later write of the same document wins over this retry.
        if (!this.pending.has(name)) this.pending.set(name, json);
        const msg = (e as Error).message;
        if (msg !== this.lastError) console.error(`[storage] could not save ${name}: ${msg} (retrying)`);
        this.lastError = msg;
        this.retryTimer = setTimeout(() => { this.retryTimer = null; this.schedule(); }, 2000);
        this.retryTimer.unref?.();
        return;
      }
    }
  }
  async flush(timeoutMs = 10_000) {
    const until = Date.now() + timeoutMs;
    while ((this.pending.size || this.flushing) && Date.now() < until) {
      if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
      if (!this.flushing) this.schedule();
      await this.flushing;
      if (this.pending.size) await new Promise((r) => setTimeout(r, 200));
    }
    return this.pending.size === 0;
  }
  status() { return { pending: this.pending.size, lastError: this.lastError, lastWriteAt: this.lastWriteAt }; }
}

let backend: Backend | null = null;
let pgBackend: PostgresBackend | null = null;

/** Backend for JsonStore. Throws if a database is configured but storage was not initialised (a module loaded too early). */
export function storageBackend(): Backend {
  if (backend) return backend;
  if (process.env.TF_DATABASE_URL) throw new Error('TF_DATABASE_URL is set but storage is not initialised: call initStorage() before loading services');
  backend = fileBackend;
  return backend;
}

/** Hides the password of a connection string for logs. */
export const redactUrl = (url: string) => url.replace(/\/\/([^:/@]+):[^@]*@/, '//$1:***@');

export async function connect(url: string): Promise<Sql> {
  if (url.startsWith('pglite:')) {
    const where = url.slice('pglite:'.length);
    const { PGlite } = await import('@electric-sql/pglite');
    const db = where === 'memory' || !where ? new PGlite() : new PGlite(path.resolve(where));
    await db.waitReady;
    return db as unknown as Sql;
  }
  if (!/^postgres(ql)?:\/\//.test(url)) throw new Error('TF_DATABASE_URL must start with postgres:// or postgresql:// (or pglite: for an embedded database)');
  const { Pool } = await import('pg');
  const pool = new Pool({ connectionString: url, max: 4, connectionTimeoutMillis: 10_000, idleTimeoutMillis: 30_000 });
  pool.on('error', (e) => console.error('[storage] database connection error:', e.message));
  await pool.query('SELECT 1');
  return pool as unknown as Sql;
}

export async function ensureSchema(sql: Sql) {
  await sql.query(`CREATE TABLE IF NOT EXISTS tf_documents (
    name text PRIMARY KEY,
    data jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await sql.query('CREATE TABLE IF NOT EXISTS tf_meta (key text PRIMARY KEY, value text NOT NULL)');
}

/** JSON documents in a data directory (top-level *.json that JsonStore owns). */
export function jsonDocuments(dir = DATA_DIR): string[] {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json') && !NOT_DOCUMENTS.has(f) && fs.statSync(path.join(dir, f)).isFile()).sort();
  } catch { return []; }
}

/** Imports JSON documents into the database. Existing rows are kept unless `overwrite`. */
export async function importJson(sql: Sql, dir = DATA_DIR, overwrite = false) {
  const imported: string[] = []; const skipped: string[] = []; const failed: { name: string; error: string }[] = [];
  for (const name of jsonDocuments(dir)) {
    let json: string;
    try { json = toJson(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))); }
    catch (e) { failed.push({ name, error: `not valid JSON: ${(e as Error).message}` }); continue; }
    const { rows } = await sql.query(
      overwrite
        ? 'INSERT INTO tf_documents (name, data) VALUES ($1, $2::jsonb) ON CONFLICT (name) DO UPDATE SET data = EXCLUDED.data, updated_at = now() RETURNING name'
        : 'INSERT INTO tf_documents (name, data) VALUES ($1, $2::jsonb) ON CONFLICT (name) DO NOTHING RETURNING name',
      [name, json],
    );
    (rows.length ? imported : skipped).push(name);
  }
  return { imported, skipped, failed };
}

/** Writes every database document to `dir` as JSON files (to move back to file storage, or for a backup). */
export async function exportJson(sql: Sql, dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  const { rows } = await sql.query('SELECT name, data FROM tf_documents ORDER BY name');
  for (const r of rows) {
    const name = String(r.name);
    if (name.includes('/') || name.includes('\\') || name.includes('..')) continue;
    const tmp = path.join(dir, name + '.tmp');
    fs.writeFileSync(tmp, JSON.stringify(typeof r.data === 'string' ? JSON.parse(r.data) : r.data, null, 2));
    fs.renameSync(tmp, path.join(dir, name));
  }
  return rows.map((r) => String(r.name));
}

/**
 * Chooses the backend. With TF_DATABASE_URL: connects, creates the tables, imports the JSON documents once,
 * and loads every document. Call before importing any module that creates a JsonStore.
 */
export async function initStorage(url = process.env.TF_DATABASE_URL ?? '') {
  if (!url) { backend = fileBackend; return { kind: 'json' as const }; }
  const sql = await connect(url);
  await ensureSchema(sql);
  const done = await sql.query("SELECT value FROM tf_meta WHERE key = 'json_import'");
  let imported = 0;
  if (!done.rows.length) {
    const r = await importJson(sql);
    imported = r.imported.length;
    for (const f of r.failed) console.warn(`[storage] not imported: ${f.name}: ${f.error}`);
    await sql.query("INSERT INTO tf_meta (key, value) VALUES ('json_import', $1) ON CONFLICT (key) DO NOTHING",
      [JSON.stringify({ at: new Date().toISOString(), from: DATA_DIR, imported: r.imported, skipped: r.skipped })]);
    if (imported) console.log(`[storage] imported ${imported} JSON document(s) from ${DATA_DIR} into the database (one time; the files are no longer used)`);
  }
  pgBackend = new PostgresBackend(sql, redactUrl(url));
  await pgBackend.load();
  backend = pgBackend;
  return { kind: 'postgres' as const, imported };
}

/** Waits for pending database writes (call on shutdown). True when everything was written. */
export async function flushStorage(timeoutMs?: number) { return pgBackend ? pgBackend.flush(timeoutMs) : true; }

export async function closeStorage() {
  const ok = await flushStorage();
  const sql = pgBackend?.sql;
  pgBackend = null; backend = null;
  await (sql?.end?.() ?? sql?.close?.());
  return ok;
}

export function storageStatus() {
  const b = backend ?? (process.env.TF_DATABASE_URL ? null : fileBackend);
  if (!b) return { kind: 'uninitialised' as const };
  if (b.kind === 'json') return { kind: 'json' as const, dir: DATA_DIR };
  return { kind: 'postgres' as const, database: pgBackend!.label, ...pgBackend!.status() };
}
