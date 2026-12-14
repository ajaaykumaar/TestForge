/**
 * Test data sets per project, with values per environment.
 *
 * A set ("users", "cards") has columns and rows. Rows are kept per environment (environment id, or '*' for
 * any environment without its own rows). Columns marked secret are encrypted at rest and masked in the API.
 * A Cucumber run gets the rows for its environment in a temporary JSON file (TF_TEST_DATA_FILE) that is
 * deleted when the run ends; the step `Given I use the test data "users"` loads a row into the scenario's
 * variables so later steps can use <username>.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DATA_DIR } from '../config';
import { decrypt, encrypt } from '../lib/crypto';
import { JsonStore } from '../lib/json-store';
import { environments } from './settings';

export interface DataSet {
  id: string; name: string; description: string;
  columns: string[];
  secretColumns: string[];
  /** env id or '*' → rows (one value per column, secret columns encrypted). */
  variants: Record<string, string[][]>;
  updatedBy: string; updatedAt: string;
}

const NAME_RE = /^[a-z][a-z0-9_-]{0,39}$/;
const COL_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,39}$/;
const MAX_ROWS = 500;
const MASK = '••••••';
const TMP_DIR = path.join(DATA_DIR, 'tmp');

const stores = new Map<string, JsonStore<{ sets: DataSet[] }>>();
const storeOf = (pid: string) => {
  let s = stores.get(pid);
  if (!s) { s = new JsonStore(`testdata-${pid}.json`, () => ({ sets: [] })); stores.set(pid, s); }
  return s;
};

/**
 * API view: secret values masked. A mask carries a reference to the stored cell (`••••••@env/row`), so saving it
 * back keeps that value even after rows were deleted or reordered.
 */
function view(s: DataSet) {
  const secret = new Set(s.secretColumns.map((c) => s.columns.indexOf(c)));
  const variants = Object.fromEntries(Object.entries(s.variants).map(([env, rows]) => [env, rows.map((r, ri) => r.map((v, i) => (secret.has(i) ? (v ? `${MASK}@${env}/${ri}` : '') : v)))]));
  return { ...s, variants, rows: Object.values(s.variants).reduce((n, r) => n + r.length, 0) };
}

function normalise(input: Record<string, unknown>, prev?: DataSet): Omit<DataSet, 'id' | 'updatedBy' | 'updatedAt'> {
  const name = String(input.name ?? prev?.name ?? '').trim().toLowerCase();
  if (!NAME_RE.test(name)) throw new Error('Name: lower case letters, digits, - and _, starting with a letter (e.g. "users")');
  const columns = (Array.isArray(input.columns) ? input.columns : prev?.columns ?? []).map((c) => String(c).trim()).filter(Boolean);
  if (!columns.length) throw new Error('Add at least one column');
  if (columns.length > 40) throw new Error('At most 40 columns');
  for (const c of columns) if (!COL_RE.test(c)) throw new Error(`Column "${c}": letters, digits, _ and -, starting with a letter`);
  if (new Set(columns).size !== columns.length) throw new Error('Column names must be unique');
  const secretColumns = (Array.isArray(input.secretColumns) ? input.secretColumns : prev?.secretColumns ?? []).map(String).filter((c) => columns.includes(c));
  const rawVariants = (input.variants ?? prev?.variants ?? {}) as Record<string, unknown>;
  const variants: Record<string, string[][]> = {};
  let total = 0;
  for (const [env, rows] of Object.entries(rawVariants)) {
    if (env !== '*' && !environments.raw(env)) throw new Error(`Unknown environment "${env}"`);
    if (!Array.isArray(rows)) continue;
    const out: string[][] = [];
    rows.forEach((row) => {
      const cells = Array.isArray(row) ? row : columns.map((c) => (row as Record<string, unknown>)?.[c]);
      const vals = columns.map((c, i) => {
        const v = String(cells[i] ?? '').slice(0, 4000);
        if (!secretColumns.includes(c)) return v;
        if (v.startsWith(MASK)) {
          // Unchanged secret: keep the stored value the mask points at (same column, its original env and row).
          const ref = /^••••••@(.+)\/(\d+)$/.exec(v);
          const pi = prev?.columns.indexOf(c) ?? -1;
          const old = ref && pi >= 0 ? prev?.variants[ref[1]]?.[Number(ref[2])]?.[pi] : undefined;
          return old && prev?.secretColumns.includes(c) ? old : '';
        }
        return v ? encrypt(v) : '';
      });
      if (vals.some((v) => v !== '')) out.push(vals);
    });
    total += out.length;
    if (out.length) variants[env] = out;
  }
  if (total > MAX_ROWS) throw new Error(`At most ${MAX_ROWS} rows per data set`);
  return { name, description: String(input.description ?? prev?.description ?? '').slice(0, 2000), columns, secretColumns, variants };
}

export const testData = {
  list: (pid: string) => storeOf(pid).get().sets.map(view),
  get(pid: string, id: string) {
    const s = storeOf(pid).get().sets.find((x) => x.id === id);
    if (!s) throw new Error('Data set not found');
    return view(s);
  },
  create(pid: string, input: Record<string, unknown>, actor: string) {
    const n = normalise(input);
    const s: DataSet = { id: 'tds_' + randomBytes(4).toString('hex'), ...n, updatedBy: actor, updatedAt: new Date().toISOString() };
    storeOf(pid).update((d) => {
      if (d.sets.some((x) => x.name === n.name)) throw new Error(`A data set named "${n.name}" already exists`);
      d.sets.push(s);
    });
    return view(s);
  },
  update(pid: string, id: string, input: Record<string, unknown>, actor: string) {
    let out!: DataSet;
    storeOf(pid).update((d) => {
      const s = d.sets.find((x) => x.id === id);
      if (!s) throw new Error('Data set not found');
      const n = normalise(input, s);
      if (d.sets.some((x) => x.id !== id && x.name === n.name)) throw new Error(`A data set named "${n.name}" already exists`);
      Object.assign(s, n, { updatedBy: actor, updatedAt: new Date().toISOString() });
      out = s;
    });
    return view(out);
  },
  remove(pid: string, id: string) { storeOf(pid).update((d) => { d.sets = d.sets.filter((x) => x.id !== id); }); },

  /** Plain rows for one environment: the environment's own rows, else the '*' rows. */
  resolve(pid: string, envId: string): Record<string, Record<string, string>[]> {
    const out: Record<string, Record<string, string>[]> = {};
    for (const s of storeOf(pid).get().sets) {
      const rows = s.variants[envId] ?? s.variants['*'] ?? [];
      out[s.name] = rows.map((r) => Object.fromEntries(s.columns.map((c, i) => [c, s.secretColumns.includes(c) ? decrypt(r[i]) : r[i] ?? ''])));
    }
    return out;
  },

  /** Writes the run's data file (owner-only permissions); returns its path, or '' when the project has no data sets. */
  writeRunFile(pid: string, envId: string, runId: string): string {
    if (!storeOf(pid).get().sets.length) return '';
    fs.mkdirSync(TMP_DIR, { recursive: true });
    const file = path.join(TMP_DIR, `testdata-${runId}.json`);
    fs.writeFileSync(file, JSON.stringify({ env: envId, sets: testData.resolve(pid, envId) }), { mode: 0o600 });
    return file;
  },
  removeRunFile(runId: string) { fs.rmSync(path.join(TMP_DIR, `testdata-${runId}.json`), { force: true }); },
  /** Leftovers from runs interrupted by a restart. */
  sweep() { try { for (const f of fs.readdirSync(TMP_DIR)) if (f.startsWith('testdata-')) fs.rmSync(path.join(TMP_DIR, f), { force: true }); } catch { /* none */ } },
};

// No run is in progress at startup: remove data files left by runs a restart interrupted.
testData.sweep();
