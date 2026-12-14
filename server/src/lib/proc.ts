import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import path from 'node:path';
import { FRAMEWORK_DIR } from '../config';

/** Absolute path of the Playwright CLI as installed for the framework workspace (no npx / shell). */
export function playwrightCli(): string {
  const pkg = require.resolve('@playwright/test/package.json', { paths: [FRAMEWORK_DIR] });
  return path.join(path.dirname(pkg), 'cli.js');
}

/** playwright-bdd's CLI (its package exports hide dist/cli, so resolve from the main entry). */
export function bddgenCli(): string {
  return path.join(path.dirname(require.resolve('playwright-bdd', { paths: [FRAMEWORK_DIR] })), 'cli', 'index.js');
}

export function typescriptCli(): string {
  const pkg = require.resolve('typescript/package.json', { paths: [FRAMEWORK_DIR] });
  return path.join(path.dirname(pkg), 'bin', 'tsc');
}

export function spawnNode(script: string, args: string[], opts: SpawnOptions = {}): ChildProcess {
  return spawn(process.execPath, [script, ...args], { cwd: FRAMEWORK_DIR, windowsHide: true, ...opts });
}

/** Runs to completion, capturing stdout/stderr. */
export function runNode(script: string, args: string[], opts: SpawnOptions & { timeoutMs?: number } = {}) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawnNode(script, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout!.on('data', (d) => (stdout += d));
    child.stderr!.on('data', (d) => (stderr += d));
    const timer = opts.timeoutMs ? setTimeout(() => killTree(child), opts.timeoutMs) : undefined;
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

/** Kills a process and its children (Playwright workers). */
export function killTree(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  else child.kill('SIGTERM');
}
