/**
 * Append-only audit trail of every state-changing request (who, role, what, result).
 * JSONL at <data>/audit.log, rotated to audit.log.1 at 5 MB. Readable by admins via GET /api/audit.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config';

export interface AuditEntry { ts: string; actor: string; role: string; method: string; path: string; status: number; ip?: string; detail?: string }

const FILE = path.join(DATA_DIR, 'audit.log');
const MAX_BYTES = 5 * 1024 * 1024;

export function audit(entry: Omit<AuditEntry, 'ts'>) {
  try {
    if (fs.existsSync(FILE) && fs.statSync(FILE).size > MAX_BYTES) fs.renameSync(FILE, FILE + '.1');
    fs.appendFileSync(FILE, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
  } catch (e) {
    console.warn('[audit] write failed:', (e as Error).message);
  }
}

export function readAudit(limit = 200, actor?: string): AuditEntry[] {
  if (!fs.existsSync(FILE)) return [];
  const lines = fs.readFileSync(FILE, 'utf8').trim().split('\n').filter(Boolean);
  const out: AuditEntry[] = [];
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    try {
      const e = JSON.parse(lines[i]) as AuditEntry;
      if (!actor || e.actor === actor) out.push(e);
    } catch { /* skip */ }
  }
  return out;
}
