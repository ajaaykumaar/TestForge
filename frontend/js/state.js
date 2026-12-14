// Global app state: session, projects, active project. Pages read `state`; changes are broadcast on the bus.
import { api, emit } from './lib.js';

export const state = {
  auth: null,          // /auth/status payload
  user: null,          // { id, name, username, role }
  permissions: [],     // view | run | admin
  projects: [],
  project: null,       // active project
  counts: {},          // nav badges
};
const KEY = 'tf.project';

export const can = (perm) => state.permissions.includes(perm);

export async function loadSession() {
  state.auth = await api('/auth/status');
  state.user = state.auth.user;
  state.permissions = state.auth.permissions ?? [];
  return state.auth;
}

export async function loadProjects() {
  const { projects } = await api('/projects');
  state.projects = projects;
  const wanted = new URLSearchParams(location.hash.split('?')[1] || '').get('project') || localStorage.getItem(KEY);
  state.project = projects.find((p) => p.id === wanted) ?? projects[0] ?? null;
  if (state.project) localStorage.setItem(KEY, state.project.id);
  return projects;
}

export function setProject(id) {
  const p = state.projects.find((x) => x.id === id);
  if (!p || p.id === state.project?.id) return;
  state.project = p;
  localStorage.setItem(KEY, p.id);
  emit('project', p);
}

/** Upserts a project in state (after create/update) and optionally activates it. */
export function putProject(p, activate = false) {
  const i = state.projects.findIndex((x) => x.id === p.id);
  if (i >= 0) state.projects[i] = p; else state.projects.push(p);
  if (activate || state.project?.id === p.id) { state.project = p; localStorage.setItem(KEY, p.id); }
  emit('project', state.project);
}
export function dropProject(id) {
  state.projects = state.projects.filter((p) => p.id !== id);
  if (state.project?.id === id) { state.project = state.projects[0] ?? null; if (state.project) localStorage.setItem(KEY, state.project.id); else localStorage.removeItem(KEY); }
  emit('project', state.project);
}

/** Project-scoped API path: papi('/testcases') → /projects/<id>/testcases */
export const pp = (path) => `/projects/${encodeURIComponent(state.project?.id ?? '_')}${path}`;
