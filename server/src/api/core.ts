/**
 * Core API: users (admin), own account, projects and project scoping.
 * Mounted at /api before the legacy router. Project-scoped routers mount under /api/projects/:pid.
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import { h, HttpError, principal, actorName } from '../lib/http';
import { users } from '../services/users';
import { projects, executionEngine, TOOL_LANGUAGES, WEB_TOOLS, MOBILE_TOOLS, TEST_TYPES, type Project } from '../services/projects';
import { runs } from '../services/runs';
import { deviceLab } from '../services/devices';
import { dashboardStats } from '../services/analysis';
import { defects } from '../services/defects';
import { healing } from '../services/healing';

export const core = express.Router();
core.use(express.json({ limit: '1mb' }));

const me = (res: Response) => {
  const p = principal(res);
  if (!p?.id) throw new HttpError(400, 'This action needs a user account (you are signed in with a service token).');
  return p.id;
};

// ── Own account ───────────────────────────────────────────────────────
core.get('/me', h((_req, res) => {
  const p = principal(res);
  return p?.id ? users.getPublic(p.id) : { name: p?.name ?? 'local', role: p?.role ?? 'admin', service: true };
}));
core.post('/auth/password', h((req, res) => { users.changePassword(me(res), req.body?.current, req.body?.password); return { ok: true }; }));
core.post('/me/tokens', h((req, res) => users.createToken(me(res), String(req.body?.name ?? ''))));
core.delete('/me/tokens/:id', h((req, res) => { users.revokeToken(me(res), req.params.id); return { ok: true }; }));

// ── Users (admin) ─────────────────────────────────────────────────────
core.get('/users', h(() => ({ users: users.list() })));
core.post('/users', h((req, res) => users.create(req.body ?? {}, actorName(res))));
core.patch('/users/:id', h((req, res) => users.update(req.params.id, req.body ?? {}, principal(res)?.id)));
core.delete('/users/:id', h((req, res) => { users.remove(req.params.id, principal(res)?.id); return { ok: true }; }));

// ── Projects ──────────────────────────────────────────────────────────
const view = (p: Project) => ({ ...p, engine: executionEngine(p) });
core.get('/projects/meta', h(() => ({ webTools: WEB_TOOLS, mobileTools: MOBILE_TOOLS, languages: TOOL_LANGUAGES, testTypes: TEST_TYPES })));
core.get('/projects', h((_req, res) => ({ projects: projects.list().filter((p) => users.canAccess(principal(res), p.id)).map(view) })));
core.post('/projects', h((req, res) => view(projects.create(req.body ?? {}, actorName(res)))));

/** Every /projects/:pid/* request: the project must exist and the caller must have access. */
export function projectScope(req: Request, res: Response, next: NextFunction) {
  const p = projects.find(req.params.pid);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  if (!users.canAccess(principal(res), p.id)) return res.status(403).json({ error: 'You do not have access to this project. Ask an admin.' });
  res.locals.project = p;
  next();
}
export const projectOf = (res: Response) => res.locals.project as Project;

core.get('/projects/:pid', projectScope, h((_req, res) => view(projectOf(res))));
core.patch('/projects/:pid', projectScope, h((req, res) => view(projects.update(projectOf(res).id, req.body ?? {}))));
core.delete('/projects/:pid', projectScope, h((_req, res) => { projects.remove(projectOf(res).id); return { ok: true }; }));
core.get('/projects/:pid/dashboard', projectScope, h((_req, res) => dashboardStats(projectOf(res).id)));
core.get('/projects/:pid/nav-counts', projectScope, h((_req, res) => {
  const p = projectOf(res);
  const active = runs.active(p.id);
  const targets = deviceLab.targets();
  return {
    runningRuns: active.filter((r) => r.status === 'running' || r.status === 'queued').length,
    devices: { android: targets.filter((t) => t.platform === 'android').length, ios: targets.filter((t) => t.platform === 'ios').length },
    openDefects: defects.summary(p.id).open,
    healing: healing.candidates(p.id).length,
  };
}));
