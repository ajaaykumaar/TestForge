/**
 * Projects: the unit everything else is scoped to (test cases, runs, agents, environments, boards).
 *
 * Rules (enforced here, mirrored in the wizard):
 *  - platforms is ['web'] or any non-empty subset of ['android','ios']; web never mixes with mobile.
 *  - Mobile projects use Appium only. Web projects choose Playwright, Selenium, Cypress or WebdriverIO.
 *  - Cucumber (BDD) is on by default. Feature files are tool-agnostic: in-app execution always uses the
 *    Playwright runner (playwright-bdd for web, Playwright + Appium/WebdriverIO for mobile); the chosen
 *    tool decides which step-definition code is generated for export.
 */
import crypto from 'node:crypto';
import { config } from '../config';
import { JsonStore } from '../lib/json-store';

export type Platform = 'web' | 'android' | 'ios';
export type Tool = 'playwright' | 'selenium' | 'cypress' | 'webdriverio' | 'appium';
export const WEB_TOOLS: Tool[] = ['playwright', 'selenium', 'cypress', 'webdriverio'];
export const MOBILE_TOOLS: Tool[] = ['appium'];
export const TOOL_LANGUAGES: Record<Tool, string[]> = {
  playwright: ['typescript'], cypress: ['typescript'], webdriverio: ['typescript'],
  selenium: ['java', 'typescript'], appium: ['typescript', 'java'],
};
export const TEST_TYPES = ['story', 'smoke', 'sanity', 'regression', 'e2e', 'api', 'a11y', 'perf', 'security', 'visual', 'crossbrowser', 'integration'] as const;

export interface Project {
  id: string;
  key: string;              // short code used in TC ids: WEB-TC-0001
  name: string;
  description: string;
  platforms: Platform[];
  tool: Tool;
  language: string;
  bdd: boolean;             // Cucumber feature files + step definitions
  baseUrl: string;          // web
  app: { androidPackage?: string; androidActivity?: string; iosBundleId?: string };
  testTypes: string[];
  tracker: { kind?: 'jira' | 'github-issues'; projectKey?: string; repo?: string };
  repo: { name?: string; baseBranch?: string; specRoot?: string };
  createdAt: string;
  createdBy: string;
  updatedAt: string;
}

const KEY_RE = /^[A-Z][A-Z0-9]{1,9}$/;
const ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const PKG_RE = /^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/;

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'project';

/** Validates + normalises input. `prev` = existing project for partial updates. Pure (unit-tested). */
export function normaliseProject(input: Record<string, unknown>, prev?: Project): Omit<Project, 'id' | 'createdAt' | 'createdBy' | 'updatedAt'> {
  const pick = <T>(k: string, d: T): T => (input[k] !== undefined ? (input[k] as T) : d);
  const name = String(pick('name', prev?.name ?? '')).trim().slice(0, 60);
  if (name.length < 2) throw new Error('Project name is required.');
  const platforms = [...new Set((pick<unknown[]>('platforms', prev?.platforms ?? []) || []).map(String))] as Platform[];
  if (!platforms.length) throw new Error('Choose the type of app: Web, Android or iOS.');
  if (platforms.some((p) => !['web', 'android', 'ios'].includes(p))) throw new Error('Unknown platform.');
  if (platforms.includes('web') && platforms.length > 1) throw new Error('A project is either a web app or a mobile app. Create a separate project for the other.');
  const mobile = !platforms.includes('web');
  let tool = String(pick('tool', prev?.tool ?? (mobile ? 'appium' : 'playwright'))) as Tool;
  if (mobile && tool !== 'appium') throw new Error('Mobile app projects use Appium.');
  if (!mobile && !WEB_TOOLS.includes(tool)) throw new Error(`Web projects use one of: ${WEB_TOOLS.join(', ')}.`);
  const langs = TOOL_LANGUAGES[tool];
  let language = String(pick('language', prev?.tool === tool ? prev.language : langs[0]));
  if (!langs.includes(language)) language = langs[0];
  const key = String(pick('key', prev?.key ?? name.replace(/[^A-Za-z0-9]/g, '').slice(0, 6))).toUpperCase();
  if (!KEY_RE.test(key)) throw new Error('Project key: 2–10 letters/digits, starting with a letter (e.g. SHOP).');
  const baseUrl = String(pick('baseUrl', prev?.baseUrl ?? '')).trim();
  if (!mobile) {
    if (!baseUrl) throw new Error('Base URL of the web app is required.');
    try { const u = new URL(baseUrl); if (!/^https?:$/.test(u.protocol)) throw 0; } catch { throw new Error('Base URL must be an http(s) URL.'); }
  }
  const appIn = (pick<Record<string, unknown>>('app', prev?.app ?? {}) || {}) as Record<string, unknown>;
  const app: Project['app'] = {};
  for (const k of ['androidPackage', 'iosBundleId'] as const) {
    const v = String(appIn[k] ?? '').trim();
    if (v) { if (!PKG_RE.test(v)) throw new Error(`${k === 'androidPackage' ? 'Android package' : 'iOS bundle id'} looks wrong (e.g. com.acme.shop).`); app[k] = v; }
  }
  const act = String(appIn.androidActivity ?? '').trim();
  if (act) { if (!/^[\w.$]{1,200}$/.test(act)) throw new Error('Android activity looks wrong.'); app.androidActivity = act; }
  const testTypes = (pick<unknown[]>('testTypes', prev?.testTypes ?? ['story', 'smoke', 'sanity', 'regression', 'e2e']) || []).map(String).filter((t) => (TEST_TYPES as readonly string[]).includes(t));
  const trIn = (pick<Record<string, unknown>>('tracker', prev?.tracker ?? {}) || {}) as Record<string, unknown>;
  const tracker: Project['tracker'] = {};
  if (trIn.kind === 'jira' || trIn.kind === 'github-issues') tracker.kind = trIn.kind;
  if (trIn.projectKey) { const k = String(trIn.projectKey).toUpperCase(); if (!KEY_RE.test(k)) throw new Error('Jira project key looks wrong.'); tracker.projectKey = k; }
  if (trIn.repo) { const r = String(trIn.repo); if (!REPO_RE.test(r)) throw new Error('Board repository must be owner/repo.'); tracker.repo = r; }
  const repoIn = (pick<Record<string, unknown>>('repo', prev?.repo ?? {}) || {}) as Record<string, unknown>;
  const repo: Project['repo'] = {};
  if (repoIn.name) { const r = String(repoIn.name); if (!REPO_RE.test(r)) throw new Error('Code repository must be owner/repo.'); repo.name = r; }
  if (repoIn.baseBranch) { const b = String(repoIn.baseBranch); if (!/^[\w./-]{1,100}$/.test(b)) throw new Error('Base branch looks wrong.'); repo.baseBranch = b; }
  if (repoIn.specRoot) { const sr = String(repoIn.specRoot); if (!/^[\w./-]{1,200}$/.test(sr) || sr.includes('..')) throw new Error('Spec folder looks wrong.'); repo.specRoot = sr; }
  return {
    key, name, description: String(pick('description', prev?.description ?? '')).slice(0, 500),
    platforms: (['web', 'android', 'ios'] as Platform[]).filter((p) => platforms.includes(p)),
    tool, language, bdd: !!pick('bdd', prev?.bdd ?? true), baseUrl: mobile ? '' : baseUrl.replace(/\/+$/, ''), app, testTypes, tracker, repo,
  };
}

export const isMobile = (p: Pick<Project, 'platforms'>) => !p.platforms.includes('web');
/** The engine that executes tests inside TestForge (other tools are export targets). */
export const executionEngine = (p: Pick<Project, 'platforms'>) => (isMobile(p) ? 'playwright+appium' : 'playwright');

export const DEFAULT_PROJECT_ID = 'default';

class Projects {
  private store = new JsonStore<{ projects: Project[] }>('projects.json', () => ({
    // Existing installs: everything created before projects existed belongs to this one.
    projects: [{
      id: DEFAULT_PROJECT_ID, key: 'ACME', name: 'Acme Web', description: 'Demo storefront and workplace app (migrated workspace).',
      platforms: ['web'], tool: 'playwright', language: 'typescript', bdd: true, baseUrl: process.env.BASE_URL || config.demoBaseUrl,
      app: {}, testTypes: ['story', 'smoke', 'sanity', 'regression', 'e2e', 'api', 'a11y', 'visual'], tracker: {},
      repo: config.github.repo ? { name: config.github.repo, baseBranch: config.github.baseBranch || undefined, specRoot: config.github.specRoot } : {},
      createdAt: new Date().toISOString(), createdBy: 'migration', updatedAt: new Date().toISOString(),
    }],
  }));

  list() { return this.store.get().projects; }
  get(id: string) { const p = this.list().find((x) => x.id === id); if (!p) throw new Error('Project not found'); return p; }
  find(id: string) { return this.list().find((x) => x.id === id); }

  create(input: Record<string, unknown>, actor: string): Project {
    const n = normaliseProject(input);
    if (this.list().some((p) => p.key === n.key)) throw new Error(`Project key ${n.key} is already used.`);
    if (this.list().some((p) => p.name.toLowerCase() === n.name.toLowerCase())) throw new Error('A project with that name exists.');
    let id = slug(n.name);
    if (!ID_RE.test(id) || ['meta', 'new'].includes(id)) id = `p-${crypto.randomBytes(3).toString('hex')}`;
    while (this.find(id)) id = `${slug(n.name).slice(0, 30)}-${crypto.randomBytes(2).toString('hex')}`;
    const now = new Date().toISOString();
    const p: Project = { ...n, id, createdAt: now, createdBy: actor, updatedAt: now };
    this.store.update((d) => { d.projects.push(p); });
    return p;
  }

  update(id: string, input: Record<string, unknown>): Project {
    const prev = this.get(id);
    // The app type of a project is fixed once created: test assets depend on it.
    if (input.platforms !== undefined) {
      const was = isMobile(prev);
      const now = !(input.platforms as string[]).includes('web');
      if (was !== now) throw new Error('A project cannot switch between web and mobile. Create a new project instead.');
    }
    const n = normaliseProject(input, prev);
    if (this.list().some((p) => p.id !== id && p.key === n.key)) throw new Error(`Project key ${n.key} is already used.`);
    const next: Project = { ...prev, ...n, updatedAt: new Date().toISOString() };
    this.store.update((d) => { d.projects = d.projects.map((p) => (p.id === id ? next : p)); });
    return next;
  }

  remove(id: string) {
    this.get(id);
    if (this.list().length === 1) throw new Error('This is the last project; create another one before deleting it.');
    this.store.update((d) => { d.projects = d.projects.filter((p) => p.id !== id); });
  }
}

export const projects = new Projects();
