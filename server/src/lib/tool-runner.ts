/**
 * Shared plumbing for external test tools (k6, JMeter, ZAP, Newman): run a process with a log tail and a hard time
 * limit, keep jobs of one kind strictly one at a time, and serve a tool's HTML report from this origin.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import { killTree } from './proc';

export interface ToolRun { code: number | null; log: string[]; timedOut: boolean }

/** Runs `file args` without a shell. Output is kept as the last `logLines` lines. */
export function runTool(o: {
  file: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; limitMs: number;
  onChild?: (c: ChildProcess) => void; logLines?: number;
}): Promise<ToolRun> {
  const max = o.logLines ?? 200;
  const log: string[] = [];
  const push = (chunk: string) => {
    for (const l of chunk.split(/\r?\n/)) if (l.trim()) log.push(l.slice(0, 500));
    if (log.length > max * 2) log.splice(0, log.length - max);
  };
  return new Promise((resolve, reject) => {
    let timedOut = false;
    const child = spawn(o.file, o.args, { cwd: o.cwd, env: o.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    o.onChild?.(child);
    const timer = setTimeout(() => { timedOut = true; push(`TestForge: stopped after ${Math.round(o.limitMs / 60000)} min`); killTree(child); }, o.limitMs);
    child.stdout!.on('data', (d) => push(String(d)));
    child.stderr!.on('data', (d) => push(String(d)));
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, log: log.slice(-max), timedOut }); });
  });
}

/** Jobs that compete for the same machine run one at a time, in order. */
export class SerialQueue {
  private queue: { id: string; run: () => Promise<void> }[] = [];
  current: { id: string; child?: ChildProcess; aborted: boolean } | undefined;

  push(id: string, run: () => Promise<void>) { this.queue.push({ id, run }); void this.pump(); }
  /** Removes a job that has not started. */
  drop(id: string) { const i = this.queue.findIndex((q) => q.id === id); if (i < 0) return false; this.queue.splice(i, 1); return true; }
  /** Stops the running job; returns false when `id` is not the one running. */
  abort(id: string) {
    if (this.current?.id !== id) return false;
    this.current.aborted = true;
    if (this.current.child) killTree(this.current.child);
    return true;
  }
  private async pump() {
    if (this.current) return;
    const job = this.queue.shift();
    if (!job) return;
    this.current = { id: job.id, aborted: false };
    try { await job.run(); } finally { this.current = undefined; void this.pump(); }
  }
}

// A tool's HTML report is served from this origin: the session cookie is SameSite=Strict, so a sandboxed copy could
// not load its own script files. The CSP forbids any network call from script, so a label or a server response that
// is echoed into a report can neither call the API nor send data elsewhere.
export const REPORT_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; form-action 'none'; frame-ancestors 'self'; base-uri 'none'";

/** Sends `rel` (default index.html) from `dir`, refusing anything outside it or hidden. */
export function sendReportFile(req: Request, res: Response, dir: string, rel: string | undefined) {
  // A URL without the trailing slash breaks the report's relative links.
  if (!rel && !req.path.endsWith('/')) return res.redirect(req.originalUrl.replace(/\/report(\?|$)/, '/report/$1'));
  const name = rel || 'index.html';
  const file = path.resolve(dir, name);
  if (!file.startsWith(dir + path.sep) || /(^|[\\/])\./.test(name) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.status(404).json({ error: 'Not in this report' });
  res.setHeader('Content-Security-Policy', REPORT_CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(file);
}
