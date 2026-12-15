/**
 * Database storage tools (uses TF_DATABASE_URL, or --url).
 *   npm run db -w server -- status              documents in the database and when JSON was imported
 *   npm run db -w server -- migrate [--force]   import the JSON documents of TF_DATA_DIR (--force: overwrite rows)
 *   npm run db -w server -- export <dir>        write every document as a JSON file (back to file storage, or a backup)
 * Stop TestForge before migrate --force or export: a running server keeps its own copy in memory.
 */
import { connect, ensureSchema, exportJson, importJson, jsonDocuments, redactUrl } from '../lib/storage';
import { DATA_DIR } from '../config';

async function main() {
  const args = process.argv.slice(2);
  const flag = (n: string) => { const i = args.indexOf(n); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };
  const url = flag('--url') ?? process.env.TF_DATABASE_URL ?? '';
  const force = args.includes('--force');
  const [cmd, arg] = args.filter((a) => a !== '--force');
  if (!url) throw new Error('Set TF_DATABASE_URL (or pass --url postgres://…)');
  if (!['status', 'migrate', 'export'].includes(cmd ?? '')) throw new Error('Usage: db status | db migrate [--force] | db export <dir>');
  const sql = await connect(url);
  try {
    await ensureSchema(sql);
    console.log(`Database: ${redactUrl(url)}`);
    if (cmd === 'status') {
      const { rows } = await sql.query('SELECT name, updated_at, length(data::text) AS bytes FROM tf_documents ORDER BY name');
      const meta = await sql.query("SELECT value FROM tf_meta WHERE key = 'json_import'");
      for (const r of rows) console.log(`  ${String(r.name).padEnd(40)} ${String(r.bytes).padStart(9)} B  ${new Date(String(r.updated_at)).toISOString()}`);
      console.log(`${rows.length} document(s).`);
      const m = meta.rows[0] ? JSON.parse(String(meta.rows[0].value)) : null;
      console.log(m ? `JSON imported ${m.at} from ${m.from} (${m.imported.length} document(s)).` : 'JSON not imported yet: the server imports it on its first start.');
      console.log(`${jsonDocuments().length} JSON document(s) in ${DATA_DIR}.`);
    } else if (cmd === 'migrate') {
      const r = await importJson(sql, DATA_DIR, force);
      await sql.query("INSERT INTO tf_meta (key, value) VALUES ('json_import', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
        [JSON.stringify({ at: new Date().toISOString(), from: DATA_DIR, imported: r.imported, skipped: r.skipped })]);
      console.log(`Imported ${r.imported.length}, kept ${r.skipped.length} existing${force ? '' : ' (use --force to overwrite them)'}, failed ${r.failed.length}.`);
      for (const f of r.failed) console.log(`  ${f.name}: ${f.error}`);
      if (r.failed.length) process.exitCode = 1;
    } else {
      if (!arg) throw new Error('Give the directory to export to');
      const names = await exportJson(sql, arg);
      console.log(`Wrote ${names.length} document(s) to ${arg}. Point TF_DATA_DIR there and unset TF_DATABASE_URL to use file storage.`);
    }
  } finally {
    await (sql.end?.() ?? sql.close?.());
  }
}
main().catch((e) => { console.error((e as Error).message); process.exit(1); });
