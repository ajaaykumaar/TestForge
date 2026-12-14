/**
 * Live NDJSON stream reporter for the TestForge control plane.
 *
 * Every event is one stdout line: `@@tf@@{"type": ..., ...}`. The server spawns Playwright,
 * parses these lines, persists them on the run record and fans them out over WebSocket.
 * Worker-side events (console/network/screencast frames from fixtures) arrive via onStdOut and are
 * re-emitted with the owning test's id and retry so the UI can correlate them with steps.
 */
import type {
  FullConfig, FullResult, Reporter, Suite, TestCase, TestError, TestResult, TestStep,
} from '@playwright/test/reporter';
import path from 'node:path';
import { classifyAttempts, errorSignature, type AttemptStatus } from '../flaky-classifier';
import { TF_MARKER } from '../tf-channel';

const ANSI = /\u001b\[[0-9;]*m/g;
const STEP_CATEGORIES = new Set(['test.step', 'pw:api', 'expect']);
const INLINE_JSON_ATTACHMENTS = new Set(['a11y-violations', 'web-vitals', 'security-findings', 'explore-findings']);

export default class StreamReporter implements Reporter {
  private rootDir = process.cwd();
  private stepIds = new WeakMap<TestStep, string>();
  private stepSeq = 0;

  printsToStdio() {
    return true;
  }

  private emit(event: Record<string, unknown>) {
    process.stdout.write(TF_MARKER + JSON.stringify({ ts: Date.now(), ...event }) + '\n');
  }

  private rel(file: string) {
    return path.relative(this.rootDir, file).split(path.sep).join('/');
  }

  private testMeta(test: TestCase) {
    const project = test.parent.project()?.name ?? '';
    return {
      testId: test.id,
      title: test.title,
      titlePath: test.titlePath().filter(Boolean).slice(2),
      file: this.rel(test.location.file),
      line: test.location.line,
      project,
      tags: test.tags,
      annotations: test.annotations,
    };
  }

  onBegin(config: FullConfig, suite: Suite) {
    // Paths relative to the framework root (where playwright.config.ts lives), e.g. "tests/e2e/x.spec.ts".
    this.rootDir = config.configFile ? path.dirname(config.configFile) : config.rootDir;
    const tests = suite.allTests();
    this.emit({
      type: 'run:begin',
      version: config.version,
      workers: config.workers,
      total: tests.length,
      projects: config.projects.map((p) => p.name),
      shard: config.shard,
      tests: tests.map((t) => this.testMeta(t)),
    });
  }

  onTestBegin(test: TestCase, result: TestResult) {
    this.emit({
      type: 'test:begin',
      ...this.testMeta(test),
      retry: result.retry,
      workerIndex: result.workerIndex,
      parallelIndex: result.parallelIndex,
      startTime: result.startTime.getTime(),
    });
  }

  onStepBegin(test: TestCase, result: TestResult, step: TestStep) {
    if (!STEP_CATEGORIES.has(step.category)) return;
    const stepId = `s${++this.stepSeq}`;
    this.stepIds.set(step, stepId);
    let parent = step.parent;
    while (parent && !this.stepIds.has(parent)) parent = parent.parent;
    this.emit({
      type: 'step:begin',
      testId: test.id,
      retry: result.retry,
      stepId,
      parentStepId: parent ? this.stepIds.get(parent) : undefined,
      title: step.title,
      category: step.category,
      startTime: step.startTime.getTime(),
      location: step.location ? { file: this.rel(step.location.file), line: step.location.line } : undefined,
    });
  }

  onStepEnd(test: TestCase, result: TestResult, step: TestStep) {
    const stepId = this.stepIds.get(step);
    if (!stepId) return;
    this.emit({
      type: 'step:end',
      testId: test.id,
      retry: result.retry,
      stepId,
      duration: step.duration,
      error: step.error ? this.err(step.error) : undefined,
    });
  }

  onStdOut(chunk: string | Buffer, test?: TestCase, result?: TestResult) {
    this.forwardOutput('stdout', chunk, test, result);
  }

  onStdErr(chunk: string | Buffer, test?: TestCase, result?: TestResult) {
    this.forwardOutput('stderr', chunk, test, result);
  }

  private forwardOutput(stream: 'stdout' | 'stderr', chunk: string | Buffer, test?: TestCase, result?: TestResult) {
    const text = chunk.toString();
    for (const line of text.split('\n')) {
      if (!line) continue;
      const at = line.indexOf(TF_MARKER);
      if (at >= 0) {
        try {
          const payload = JSON.parse(line.slice(at + TF_MARKER.length));
          this.emit({ ...payload, type: `live:${payload.type}`, testId: test?.id, retry: result?.retry });
        } catch { /* partial line: ignore */ }
      } else {
        this.emit({ type: 'log', stream, text: line.replace(ANSI, ''), testId: test?.id, retry: result?.retry });
      }
    }
  }

  onTestEnd(test: TestCase, result: TestResult) {
    const attempts = test.results.map((r) => ({ status: r.status as AttemptStatus, errorMessage: r.error?.message }));
    const willRetry = result.status !== 'passed' && result.status !== 'skipped' && result.retry < test.retries && test.expectedStatus === 'passed';
    this.emit({
      type: 'test:end',
      ...this.testMeta(test),
      retry: result.retry,
      workerIndex: result.workerIndex,
      status: result.status,
      expectedStatus: test.expectedStatus,
      duration: result.duration,
      outcome: test.outcome(),
      willRetry,
      classification: willRetry ? undefined : classifyAttempts(attempts, test.expectedStatus as AttemptStatus),
      errors: result.errors.map((e) => this.err(e)),
      signature: result.error ? errorSignature(result.error.message) : undefined,
      annotations: result.annotations ?? test.annotations,
      attachments: result.attachments.map((a) => ({
        name: a.name,
        contentType: a.contentType,
        path: a.path,
        body: a.body && INLINE_JSON_ATTACHMENTS.has(a.name) && a.body.length < 512_000 ? a.body.toString('utf8') : undefined,
      })),
    });
  }

  onError(error: TestError) {
    this.emit({ type: 'run:error', error: this.err(error) });
  }

  async onEnd(result: FullResult) {
    this.emit({ type: 'run:end', status: result.status, duration: result.duration, startTime: result.startTime.getTime() });
  }

  private err(e: TestError) {
    return {
      message: (e.message ?? '').replace(ANSI, ''),
      stack: e.stack?.replace(ANSI, ''),
      snippet: e.snippet?.replace(ANSI, ''),
      location: e.location ? { file: this.rel(e.location.file), line: e.location.line, column: e.location.column } : undefined,
    };
  }
}
