/**
 * Summary / notification reporter.
 *  - Writes a compact `summary.json` (totals, per-project pass rates, classified failures, flaky list).
 *  - Maintains a rolling per-test outcome history (`history.json`) and flags chronically flaky tests.
 *  - Notifies a Slack/Teams-compatible webhook and/or email when deterministic failures exist.
 */
import type { FullConfig, FullResult, Reporter, Suite, TestCase } from '@playwright/test/reporter';
import fs from 'node:fs';
import path from 'node:path';
import { env } from '../../config/env';
import {
  classifyAttempts, errorSignature, flakinessScore, FLAKY_QUARANTINE_THRESHOLD, isBlocking,
  type AttemptStatus, type Classification,
} from '../flaky-classifier';

interface Options { outputFile?: string; historyFile?: string; historySize?: number }

interface Row {
  id: string; title: string; file: string; line: number; project: string; tags: string[];
  classification: Classification; retries: number; duration: number; error?: string; signature?: string;
}

export default class SummaryReporter implements Reporter {
  private suite!: Suite;
  private config!: FullConfig;
  private readonly outputFile: string;
  private readonly historyFile: string;
  private readonly historySize: number;

  constructor(opts: Options = {}) {
    this.outputFile = opts.outputFile ?? path.resolve('reports', 'summary.json');
    this.historyFile = opts.historyFile ?? path.resolve(__dirname, '..', '..', 'reports', 'history.json');
    this.historySize = opts.historySize ?? 20;
  }

  printsToStdio() {
    return false;
  }

  onBegin(config: FullConfig, suite: Suite) {
    this.config = config;
    this.suite = suite;
  }

  async onEnd(result: FullResult) {
    const rows = this.suite.allTests().map((t) => this.row(t));
    const by = (c: Classification) => rows.filter((r) => r.classification === c);
    const projects = [...new Set(rows.map((r) => r.project))];
    const history = this.updateHistory(rows);

    const summary = {
      status: result.status,
      startedAt: result.startTime.toISOString(),
      durationMs: Math.round(result.duration),
      baseURL: env.baseURL,
      envId: env.envId,
      totals: {
        total: rows.length,
        passed: by('passed').length,
        flaky: by('flaky').length,
        failedDeterministic: by('failed-deterministic').length,
        failedInconsistent: by('failed-inconsistent').length,
        timedOut: by('timed-out').length,
        skipped: by('skipped').length,
      },
      byProject: Object.fromEntries(projects.map((p) => {
        const ran = rows.filter((r) => r.project === p && r.classification !== 'skipped');
        const ok = ran.filter((r) => r.classification === 'passed' || r.classification === 'flaky').length;
        return [p, { ran: ran.length, passed: ok, passRate: ran.length ? Number(((ok / ran.length) * 100).toFixed(1)) : null }];
      })),
      failures: rows.filter((r) => isBlocking(r.classification)),
      flaky: by('flaky'),
      chronicallyFlaky: Object.entries(history)
        .map(([id, h]) => ({ id, title: h.title, score: flakinessScore(h.outcomes) }))
        .filter((x) => x.score >= FLAKY_QUARANTINE_THRESHOLD),
    };

    fs.mkdirSync(path.dirname(this.outputFile), { recursive: true });
    fs.writeFileSync(this.outputFile, JSON.stringify(summary, null, 2));
    if (summary.failures.some((f) => f.classification === 'failed-deterministic')) await this.notify(summary);
  }

  private row(t: TestCase): Row {
    const attempts = t.results.map((r) => ({ status: r.status as AttemptStatus, errorMessage: r.error?.message }));
    const last = t.results[t.results.length - 1];
    return {
      id: t.id,
      title: t.titlePath().filter(Boolean).slice(2).join(' › '),
      file: path.relative(this.config.configFile ? path.dirname(this.config.configFile) : this.config.rootDir, t.location.file).split(path.sep).join('/'),
      line: t.location.line,
      project: t.parent.project()?.name ?? '',
      tags: t.tags,
      classification: classifyAttempts(attempts, t.expectedStatus as AttemptStatus),
      retries: Math.max(0, t.results.length - 1),
      duration: t.results.reduce((s, r) => s + r.duration, 0),
      error: last?.error?.message?.replace(/\u001b\[[0-9;]*m/g, '').split('\n')[0],
      signature: last?.error ? errorSignature(last.error.message) : undefined,
    };
  }

  private updateHistory(rows: Row[]) {
    type H = Record<string, { title: string; outcomes: Classification[] }>;
    let history: H = {};
    try { history = JSON.parse(fs.readFileSync(this.historyFile, 'utf8')); } catch { /* first run */ }
    for (const r of rows) {
      if (r.classification === 'skipped') continue;
      const h = (history[r.id] ??= { title: `${r.project} › ${r.title}`, outcomes: [] });
      h.outcomes = [...h.outcomes, r.classification].slice(-this.historySize);
    }
    fs.mkdirSync(path.dirname(this.historyFile), { recursive: true });
    fs.writeFileSync(this.historyFile, JSON.stringify(history));
    return history;
  }

  private async notify(summary: { totals: Record<string, number>; failures: Row[]; baseURL: string }) {
    const lines = summary.failures.slice(0, 10).map((f) => `• [${f.project}] ${f.title} — ${f.error ?? f.classification}`);
    const text = `:rotating_light: TestForge: ${summary.totals.failedDeterministic} deterministic failure(s) on ${summary.baseURL}\n` +
      `${summary.totals.passed} passed · ${summary.totals.flaky} flaky · ${summary.totals.total} total\n${lines.join('\n')}`;

    if (env.notify.webhookUrl) {
      try {
        const res = await fetch(env.notify.webhookUrl, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, summary }),
        });
        if (!res.ok) console.warn(`[summary-reporter] webhook responded ${res.status}`);
      } catch (e) { console.warn('[summary-reporter] webhook failed:', (e as Error).message); }
    }

    if (env.notify.smtpUrl && env.notify.emailTo) {
      try {
        const nodemailer = await import('nodemailer');
        await nodemailer.createTransport(env.notify.smtpUrl).sendMail({
          from: env.notify.emailFrom, to: env.notify.emailTo,
          subject: `TestForge: ${summary.totals.failedDeterministic} deterministic failure(s)`, text,
        });
      } catch (e) { console.warn('[summary-reporter] email failed:', (e as Error).message); }
    }
  }
}
