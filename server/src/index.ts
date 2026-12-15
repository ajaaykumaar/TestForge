/**
 * Entry point: picks the storage backend (JSON files, or PostgreSQL when TF_DATABASE_URL is set) before any
 * service module loads, then starts the control plane (server.ts). On SIGINT / SIGTERM pending database
 * writes are flushed before the process exits.
 */
import { closeStorage, initStorage, redactUrl } from './lib/storage';

async function main() {
  const url = process.env.TF_DATABASE_URL ?? '';
  try {
    const s = await initStorage(url);
    console.log(s.kind === 'postgres' ? `[storage] PostgreSQL ${redactUrl(url)}` : '[storage] JSON files in the data directory');
  } catch (e) {
    console.error(`[storage] cannot open the database${url ? ` ${redactUrl(url)}` : ''}: ${(e as Error).message}`);
    process.exit(1);
  }
  await import('./server');
  let stopping = false;
  const stop = async (sig: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[testforge] ${sig}: saving and shutting down`);
    const ok = await closeStorage().catch(() => false);
    if (!ok) console.error('[storage] some changes could not be written to the database before shutdown');
    process.exit(ok ? 0 : 1);
  };
  process.on('SIGINT', () => void stop('SIGINT'));
  process.on('SIGTERM', () => void stop('SIGTERM'));
}
void main();
