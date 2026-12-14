/**
 * External test tools TestForge drives: k6, Apache JMeter and OWASP ZAP (both need Java). Found from explicit settings
 * first (TF_K6_PATH, TF_JAVA_PATH / JAVA_HOME, TF_JMETER_HOME / JMETER_HOME, TF_ZAP_HOME / ZAP_HOME), then the PATH. The Docker image ships
 * all of them. Results are cached for a minute; `refresh` re-probes.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ToolInfo { id: string; name: string; found: boolean; version?: string; path?: string; hint: string; error?: string }

const WIN = process.platform === 'win32';
const exe = (n: string) => (WIN ? `${n}.exe` : n);

function probe(file: string, args: string[], timeoutMs = 20_000): Promise<{ ok: boolean; out: string; error?: string }> {
  return new Promise((resolve) => {
    let out = '';
    let child;
    try { child = spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { return resolve({ ok: false, out: '', error: (e as Error).message }); }
    const t = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('error', (e) => { clearTimeout(t); resolve({ ok: false, out, error: (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'not found' : e.message }); });
    child.on('close', (code) => { clearTimeout(t); resolve({ ok: code === 0, out }); });
  });
}

/** First PATH entry holding `name` (with .exe on Windows). */
function onPath(name: string): string | undefined {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const f = path.join(dir, exe(name));
    if (fs.existsSync(f)) return f;
  }
  return undefined;
}

export function k6Path() { return process.env.TF_K6_PATH || onPath('k6'); }
export function javaPath() {
  if (process.env.TF_JAVA_PATH) return process.env.TF_JAVA_PATH;
  if (process.env.JAVA_HOME) { const f = path.join(process.env.JAVA_HOME, 'bin', exe('java')); if (fs.existsSync(f)) return f; }
  return onPath('java');
}
/** JMeter's home (holding bin/ApacheJMeter.jar). TestForge runs the jar with Java directly, never the shell scripts. */
export function jmeterHome() {
  for (const h of [process.env.TF_JMETER_HOME, process.env.JMETER_HOME]) if (h && fs.existsSync(path.join(h, 'bin', 'ApacheJMeter.jar'))) return h;
  const onp = onPathRaw(WIN ? 'jmeter.bat' : 'jmeter');
  if (onp) {
    const home = path.dirname(path.dirname(fs.realpathSync(onp)));
    if (fs.existsSync(path.join(home, 'bin', 'ApacheJMeter.jar'))) return home;
  }
  return undefined;
}
/** ZAP's install folder and its main jar (zap-<version>.jar). TestForge runs the jar with Java directly. */
export function zapInstall(): { home: string; jar: string; version: string } | undefined {
  const dirs = [process.env.TF_ZAP_HOME, process.env.ZAP_HOME];
  const onp = onPathRaw(WIN ? 'zap.bat' : 'zap.sh');
  if (onp) dirs.push(path.dirname(fs.realpathSync(onp)));
  for (const home of dirs) {
    if (!home || !fs.existsSync(home)) continue;
    const jar = fs.readdirSync(home).find((f) => /^zap-\d+\.\d+\.\d+\.jar$/.test(f));
    if (jar) return { home, jar: path.join(home, jar), version: jar.slice(4, -4) };
  }
  return undefined;
}

/** PATH lookup by exact file name (`onPath` appends .exe on Windows). */
function onPathRaw(name: string) {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) { if (dir && fs.existsSync(path.join(dir, name))) return path.join(dir, name); }
  return undefined;
}

let cache: { at: number; tools: ToolInfo[] } | undefined;

export const tools = {
  async list(refresh = false): Promise<ToolInfo[]> {
    if (!refresh && cache && Date.now() - cache.at < 60_000) return cache.tools;
    const out: ToolInfo[] = [];

    const k6 = k6Path();
    const k6r = k6 ? await probe(k6, ['version']) : undefined;
    out.push({
      id: 'k6', name: 'Grafana k6', found: !!k6r?.ok, path: k6,
      version: k6r?.ok ? k6r.out.match(/v\d+\.\d+\.\d+/)?.[0] : undefined,
      error: k6 ? (k6r?.ok ? undefined : k6r?.error ?? k6r?.out.trim().slice(0, 200)) : 'not found',
      hint: 'Install k6 (https://grafana.com/docs/k6/latest/set-up/install-k6/) or set TF_K6_PATH to the k6 binary.',
    });

    const java = javaPath();
    const jr = java ? await probe(java, ['-version']) : undefined;
    out.push({
      id: 'java', name: 'Java runtime (for JMeter)', found: !!jr?.ok, path: java,
      version: jr?.ok ? jr.out.match(/version "([^"]+)"/)?.[1] : undefined,
      error: java ? (jr?.ok ? undefined : jr?.error ?? jr?.out.trim().slice(0, 200)) : 'not found',
      hint: 'Install a Java 17+ runtime (e.g. Eclipse Temurin) or set JAVA_HOME / TF_JAVA_PATH.',
    });

    const home = jmeterHome();
    let jmVersion: string | undefined;
    let jmError: string | undefined = home ? undefined : 'not found';
    if (home && java && jr?.ok) {
      // -j keeps JMeter's log out of the server's working directory.
      const r = await probe(java, ['-jar', path.join(home, 'bin', 'ApacheJMeter.jar'), '-j', path.join(os.tmpdir(), 'testforge-jmeter-version.log'), '--version'], 60_000);
      jmVersion = r.out.match(/\b(\d+\.\d+(?:\.\d+)?)\s*(?:\r?\n|$)/m)?.[1] ?? path.basename(home).match(/(\d+\.\d+(\.\d+)?)/)?.[1];
      if (!r.ok) jmError = r.error ?? r.out.trim().split('\n').pop()?.slice(0, 200);
    } else if (home) jmError = 'Java runtime not found';
    out.push({
      id: 'jmeter', name: 'Apache JMeter', found: !!home && !jmError, path: home, version: jmVersion, error: jmError,
      hint: 'Unpack Apache JMeter 5.6+ (https://jmeter.apache.org/download_jmeter.cgi) and set TF_JMETER_HOME to its folder.',
    });

    const zap = zapInstall();
    out.push({
      id: 'zap', name: 'OWASP ZAP', found: !!zap && !!jr?.ok, path: zap?.home, version: zap?.version,
      error: zap ? (jr?.ok ? undefined : 'Java runtime not found') : 'not found',
      hint: 'Unpack the ZAP cross-platform package (https://www.zaproxy.org/download/) and set TF_ZAP_HOME to its folder.',
    });

    cache = { at: Date.now(), tools: out };
    return out;
  },
  async get(id: string) { return (await this.list()).find((t) => t.id === id); },
};
