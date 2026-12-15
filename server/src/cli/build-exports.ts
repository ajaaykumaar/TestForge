/**
 * Builds every script export the way a team would after downloading it, so a template change that breaks the
 * generated project fails CI instead of a customer's build.
 *
 *   npm run exports:build -w server -- [--out <dir>] [--targets selenium-java,cypress,…] [--write-only]
 *
 * For each target it writes the export (the same zip contents Settings › Exports produces, from a sample web or mobile
 * project with sample cases that use the common step vocabulary), then:
 *   - Java (Selenium, Appium): `mvn test-compile`, then a Cucumber dry run (every step in the features must match a
 *     step definition; nothing is launched).
 *   - TypeScript (Playwright, Selenium, Cypress, WebdriverIO, Appium): `npm install --ignore-scripts` (no browser or
 *     Cypress binary downloads) and `tsc --noEmit`; Playwright also runs `bddgen`, and Selenium TS a cucumber-js dry
 *     run, which both fail on an unmatched step.
 * Exit code 1 if any target fails. Java targets need a JDK 17+ and Maven on PATH (or MAVEN_CMD); a missing tool fails
 * the target unless --skip-missing is given.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import JSZip from 'jszip';
import { EXPORT_TARGETS, type ExportTarget } from '../lib/export-templates';
import type { Project } from '../services/projects';
import type { TestCase } from '../services/testcases';

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const flag = (name: string) => args.includes(`--${name}`);
const WIN = process.platform === 'win32';

const out = path.resolve(opt('out') ?? fs.mkdtempSync(path.join(os.tmpdir(), 'tf-exports-')));
const all = Object.keys(EXPORT_TARGETS) as ExportTarget[];
const targets = (opt('targets')?.split(',').map((t) => t.trim()).filter(Boolean) ?? all) as ExportTarget[];
for (const t of targets) if (!all.includes(t)) { console.error(`Unknown target ${t}. Targets: ${all.join(', ')}`); process.exit(2); }

const now = new Date().toISOString();
const project = (mobile: boolean) => ({
  id: 'export-check', key: 'XCHK', name: 'Export check', baseUrl: 'http://localhost:4100',
  platforms: mobile ? ['android', 'ios'] : ['web'], tool: mobile ? 'appium' : 'playwright', language: 'typescript',
  app: mobile ? { androidPackage: 'com.example.shop', androidActivity: '.MainActivity', iosBundleId: 'com.example.shop' } : {},
}) as unknown as Project;

const tc = (id: string, feature: string, title: string, gherkin: string[], platforms: string[]): TestCase => ({
  id, feature, title, gherkin, platforms, type: 'functional', priority: 'P2', status: 'reviewed', tags: ['smoke'], createdAt: now, updatedAt: now,
}) as unknown as TestCase;

/** Sample cases written in the step vocabulary every export supports. */
const WEB_CASES = [
  tc('TC-1', 'Checkout', 'Shopper adds a product and sees the cart', [
    'Given I am on the home page',
    'When I click "Add to cart"',
    'And I fill "Promo code" with "SAVE20"',
    'And I press "Enter"',
    'Then I should see "Cart"',
    'And the URL should contain "/"',
    'And I should not see "Error"',
  ], ['web']),
  tc('TC-2', 'Catalog API', 'Products are listed', [
    'Given the request header "Accept" is "application/json"',
    'When I send a GET request to "/api/products"',
    'Then the response status should be 200',
    'And the response body should contain "products"',
  ], ['web']),
];
const MOBILE_CASES = [
  tc('TC-3', 'App start', 'The app opens on the home screen', [
    'Given the app is launched',
    'When I tap "Shop"',
    'Then I should see "Products"',
    'And the app should not crash',
  ], ['android']),
];

interface Step { name: string; cmd: string; args: string[]; env?: Record<string, string>; /** Output that means failure even with exit code 0. */ failOn?: RegExp }
function stepsFor(target: ExportTarget): Step[] {
  if (target === 'selenium-java' || target === 'appium-java') {
    const mvn = process.env.MAVEN_CMD || (WIN ? 'mvn.cmd' : 'mvn');
    return [
      { name: 'mvn test-compile', cmd: mvn, args: ['-B', '-q', '-ntp', 'test-compile'] },
      { name: 'cucumber dry run (every step matched)', failOn: /\b\d+ (undefined|ambiguous)\b/, cmd: mvn, args: ['-B', '-q', '-ntp', 'test', '-Dcucumber.execution.dry-run=true', '-Dcucumber.plugin=summary', '-Dsurefire.failIfNoSpecifiedTests=false'] },
    ];
  }
  const npm = WIN ? 'npm.cmd' : 'npm';
  const npx = WIN ? 'npx.cmd' : 'npx';
  const steps: Step[] = [
    { name: 'npm install', cmd: npm, args: ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], env: { CYPRESS_INSTALL_BINARY: '0', PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1' } },
    { name: 'tsc --noEmit', cmd: npx, args: ['tsc', '--noEmit', '-p', '.'] },
  ];
  if (target === 'playwright') steps.push({ name: 'bddgen (every step matched)', cmd: npx, args: ['bddgen'] });
  if (target === 'selenium-ts') steps.push({ name: 'cucumber-js dry run (every step matched)', cmd: npx, args: ['cucumber-js', '--dry-run', '--format', 'summary'], failOn: /\b\d+ (undefined|ambiguous)\b/ });
  return steps;
}

// Windows runs npm/mvn through cmd.exe (they are .cmd files): one command line, arguments are fixed strings.
const exec = (cmd: string, argv: string[], o: Parameters<typeof spawnSync>[2] = {}) => WIN
  ? spawnSync([cmd, ...argv.map((a) => (/[\s"&|<>^]/.test(a) ? `"${a}"` : a))].join(' '), { ...o, shell: true })
  : spawnSync(cmd, argv, o);
const has = (cmd: string) => exec(cmd, ['--version'], { stdio: 'ignore' }).status === 0;

async function main() {
  // The exporters load TestForge's stores: keep them away from real data.
  process.env.TF_DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'tf-exports-data-'));
  delete process.env.TF_DATABASE_URL;
  const { scriptsZip } = await import('../services/exporters');
  console.log(`Export check → ${out}`);
  const results: { target: ExportTarget; ok: boolean; skipped?: boolean; detail: string; ms: number }[] = [];
  for (const target of targets) {
    const t0 = Date.now();
    const mobile = EXPORT_TARGETS[target].mobile;
    const { buffer } = await scriptsZip(project(mobile), target, mobile ? MOBILE_CASES : WEB_CASES);
    const zip = await JSZip.loadAsync(buffer);
    const dir = path.join(out, target);
    fs.rmSync(dir, { recursive: true, force: true });
    for (const [name, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      const rel = name.split('/').slice(1).join('/');
      const file = path.join(dir, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, await entry.async('nodebuffer'));
    }
    console.log(`\n▶ ${target} (${EXPORT_TARGETS[target].label}): ${Object.keys(zip.files).filter((n) => !zip.files[n].dir).length} files`);
    if (flag('write-only')) { results.push({ target, ok: true, detail: 'written', ms: Date.now() - t0 }); continue; }

    let ok = true;
    let detail = '';
    for (const s of stepsFor(target)) {
      if (!has(s.cmd)) {
        ok = flag('skip-missing');
        detail = `${s.cmd} not found${ok ? ' (skipped)' : ''}`;
        console.log(`  ${ok ? '-' : '✖'} ${s.name}: ${detail}`);
        results.push({ target, ok, skipped: ok, detail, ms: Date.now() - t0 });
        break;
      }
      const r = exec(s.cmd, s.args, { cwd: dir, encoding: 'utf8', env: { ...process.env, ...s.env }, timeout: 15 * 60_000, maxBuffer: 64 * 1024 * 1024 });
      const output = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
      if (r.status === 0 && !s.failOn?.test(output)) { console.log(`  ✔ ${s.name}`); continue; }
      ok = false;
      detail = `${s.name} failed`;
      console.log(`  ✖ ${s.name} (exit ${r.status ?? r.signal})`);
      const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim().split('\n').slice(-60).join('\n');
      console.log(text.replace(/^/gm, '    '));
      break;
    }
    if (!results.some((x) => x.target === target)) results.push({ target, ok, detail: ok ? 'builds' : detail, ms: Date.now() - t0 });
  }

  console.log('\nSummary');
  for (const r of results) console.log(`  ${r.skipped ? '-' : r.ok ? '✔' : '✖'} ${r.target.padEnd(14)} ${r.detail} (${Math.round(r.ms / 1000)} s)`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Export builds\n\n| Target | Result |\n|---|---|\n${results.map((r) => `| ${EXPORT_TARGETS[r.target].label} | ${r.skipped ? '⏭' : r.ok ? '✅' : '❌'} ${r.detail} |`).join('\n')}\n`);
  }
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
