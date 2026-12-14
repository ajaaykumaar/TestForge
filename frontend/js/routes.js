// Route table: pattern → lazily-imported page module. A page module default-exports
//   async function (root, ctx) → optional cleanup()
// ctx = { params, query, path, navigate, head(title, sub?, actions?) , fill() }

const P = (file) => () => import(`./pages/${file}.js`);
const WF = { generate: 'wf-generate', validate: 'wf-validate', execute: 'wf-execute', pr: 'wf-pr' };

export const ROUTES = [
  ['/dashboard', P('dashboard')],
  ['/my-tasks', P('my-tasks')],
  ['/backlog', P('backlog')],
  ['/documents', P('documents')],
  ['/web/:step', (p) => (WF[p.step] ? P(WF[p.step])() : null), { platform: 'web' }],
  ['/mobile/:platform/devices', P('mobile-devices')],
  ['/mobile/:platform/:step', (p) => (WF[p.step] ? P(WF[p.step])() : null)],
  ['/repository', P('repository')],
  ['/manual', P('manual')],
  ['/releases', P('releases')],
  ['/runs', P('runs')],
  ['/runs/:id', P('run')],
  ['/healing', P('healing')],
  ['/defects', P('defects')],
  ['/explore', P('explore')],
  ['/performance', P('performance')],
  ['/security', P('security')],
  ['/collections', P('collections')],
  ['/reports', P('reports')],
  ['/traceability', P('traceability')],
  ['/flaky', P('flaky')],
  ['/agents', P('agents')],
  ['/agents/schedules', P('agents'), { tab: 'schedules' }],
  ['/environments', P('environments')],
  ['/testdata', P('testdata')],
  ['/tools', P('tools')],
  ['/device-lab', P('device-lab')],
  ['/settings/:tab', P('settings')],
  ['/projects', P('projects')],
  ['/projects/new', P('project-wizard')],
  ['/styleguide', P('styleguide')],
];

export function match(path) {
  const segs = path.split('/').filter(Boolean);
  for (const [pattern, load, extra] of ROUTES) {
    const ps = pattern.split('/').filter(Boolean);
    if (ps.length !== segs.length) continue;
    const params = { ...(extra || {}) };
    if (ps.every((p, i) => (p.startsWith(':') ? ((params[p.slice(1)] = decodeURIComponent(segs[i])), true) : p === segs[i]))) {
      if (params.platform && !['web', 'android', 'ios'].includes(params.platform)) continue;
      return { pattern, load, params };
    }
  }
  return null;
}
