// Navigation model: the left rail is computed from the active project's platform(s) and the user's role.
// Every route here has a page module in routes.js. Keep the two in step.

const WORKFLOW = (base, label = '') => [
  { path: `${base}/generate`, label: `Generate test cases${label}`, icon: 'auto_awesome' },
  { path: `${base}/validate`, label: 'Validate cases & scripts', icon: 'fact_check' },
  { path: `${base}/execute`, label: 'Execute', icon: 'play_circle', perm: 'run' },
  { path: `${base}/pr`, label: 'Raise PR', icon: 'merge', perm: 'run' },
];

/**
 * @param {{ platforms: string[] } | null} project  platforms ⊆ ['web','android','ios']
 * @param {{ role: string, permissions: string[] }} user
 * @param {{ devices?: { android: number, ios: number }, runningRuns?: number }} counts
 */
export function buildNav(project, user, counts = {}) {
  const has = (p) => !!project?.platforms?.includes(p);
  const perms = new Set(user?.permissions ?? []);
  const groups = [
    { id: 'overview', title: 'Overview', items: [
      { path: '/dashboard', label: 'Dashboard', icon: 'space_dashboard' },
      { path: '/my-tasks', label: 'My tasks', icon: 'assignment_ind' },
    ] },
    { id: 'requirements', title: 'Requirements', items: [
      { path: '/backlog', label: 'Backlog (epics & stories)', icon: 'view_kanban' },
      { path: '/documents', label: 'PRD / BRD / FRD upload', icon: 'upload_file' },
    ] },
  ];
  if (has('web')) groups.push({ id: 'web', title: 'Web testing', items: WORKFLOW('/web') });
  if (has('android') || has('ios')) {
    const sub = (p, label, ic) => ({
      sub: true, key: p, label, icon: ic,
      items: [{ path: `/mobile/${p}/devices`, label: 'Devices', icon: 'devices', count: counts.devices?.[p] }, ...WORKFLOW(`/mobile/${p}`)],
    });
    groups.push({ id: 'mobile', title: 'Mobile testing', items: [
      ...(has('android') ? [sub('android', 'Android', 'android')] : []),
      ...(has('ios') ? [sub('ios', 'iOS', 'phone_iphone')] : []),
    ] });
  }
  groups.push(
    { id: 'quality', title: 'Quality', items: [
      { path: '/repository', label: 'Test repository', icon: 'inventory_2' },
      { path: '/manual', label: 'Manual execution', icon: 'checklist' },
      { path: '/releases', label: 'Releases & cycles', icon: 'rocket_launch' },
      { path: '/runs', label: 'Runs & live trace', icon: 'monitoring', count: counts.runningRuns || undefined, live: !!counts.runningRuns },
      { path: '/healing', label: 'Self-healing', icon: 'healing', count: counts.healing || undefined },
      { path: '/defects', label: 'Defects', icon: 'bug_report', count: counts.openDefects || undefined },
      { path: '/explore', label: 'Exploratory testing', icon: 'travel_explore' },
      { path: '/performance', label: 'Performance', icon: 'speed' },
      { path: '/security', label: 'Security scans', icon: 'shield' },
      { path: '/collections', label: 'API collections', icon: 'api' },
    ] },
    { id: 'insights', title: 'Insights', items: [
      { path: '/reports', label: 'Reports & coverage', icon: 'insights' },
      { path: '/traceability', label: 'Traceability', icon: 'account_tree' },
      { path: '/flaky', label: 'Flaky tests', icon: 'stacked_line_chart' },
    ] },
    { id: 'automation', title: 'QA agents', items: [
      { path: '/agents', label: 'Agents', icon: 'smart_toy' },
      { path: '/agents/schedules', label: 'Schedules', icon: 'schedule' },
    ] },
    { id: 'infra', title: 'Infrastructure', items: [
      { path: '/environments', label: 'Environments & secrets', icon: 'dns' },
      { path: '/testdata', label: 'Test data', icon: 'dataset' },
      { path: '/tools', label: 'Test tools', icon: 'construction' },
      ...(has('android') || has('ios') ? [{ path: '/device-lab', label: 'Device lab', icon: 'developer_board' }] : []),
    ] },
    { id: 'settings', title: 'Settings', items: [
      { path: '/settings/integrations', label: 'Jira & GitHub', icon: 'hub' },
      { path: '/settings/ai', label: 'AI accounts', icon: 'psychology' },
      { path: '/settings/exports', label: 'Exports & API collection', icon: 'download' },
      { path: '/settings/ci', label: 'CI / CD', icon: 'integration_instructions' },
      { path: '/settings/notifications', label: 'Notifications', icon: 'notifications' },
      { path: '/settings/project', label: 'Project settings', icon: 'tune', perm: 'admin' },
      { path: '/settings/account', label: 'My account & tokens', icon: 'person' },
    ] },
  );
  // Hide what the role cannot use at all (server still enforces). Execute/PR stay visible but gated for viewers.
  for (const g of groups) g.items = g.items.filter((i) => !i.perm || i.perm === 'run' || perms.has(i.perm));
  return groups;
}

/** Flattened path → label lookup for breadcrumbs. */
export function navIndex(groups) {
  const idx = new Map();
  for (const g of groups) for (const it of g.items) {
    if (it.sub) for (const s of it.items) idx.set(s.path, { group: g.title, parent: it.label, label: s.label });
    else idx.set(it.path, { group: g.title, label: it.label });
  }
  return idx;
}
