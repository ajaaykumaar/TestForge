// Coach Hub: a small strength-and-conditioning app used as a system under test for TestForge.
// Modelled on publicly described features of coaching platforms (program builder, exercise library,
// assigning programs, athlete workout logging, readiness check-ins, prescribed-vs-actual reports).
// It is not affiliated with any company. Data lives in memory and resets on restart.
//
// It contains THREE DELIBERATELY PLANTED DEFECTS so the test suite has real failures to find and triage.
// Search for "PLANTED DEFECT" to see them. Set COACH_HUB_FIXED=1 to start the app with all three fixed.
//
// Run: node examples/coach-hub/server.mjs   (port 4200, or PORT)
import express from 'express';
import crypto from 'node:crypto';

const PORT = Number(process.env.PORT || 4200);
const FIXED = process.env.COACH_HUB_FIXED === '1';
const PASSWORD = 'Train-2026!';

// ── Data ───────────────────────────────────────────────────────────────
const orgs = {
  north: { id: 'north', name: 'Northside University Athletics' },
  harbor: { id: 'harbor', name: 'Harbor City FC' },
};
const users = [
  { id: 'u1', org: 'north', role: 'admin', name: 'Maya Patel', email: 'maya.admin@northside.test' },
  { id: 'u2', org: 'north', role: 'coach', name: 'Luis Rivera', email: 'coach.rivera@northside.test' },
  { id: 'u3', org: 'north', role: 'athlete', name: 'Jordan Lee', email: 'jordan.lee@northside.test', team: 'Football', position: 'Wide receiver' },
  { id: 'u4', org: 'north', role: 'athlete', name: 'Sam Ortiz', email: 'sam.ortiz@northside.test', team: 'Football', position: 'Linebacker' },
  { id: 'u5', org: 'harbor', role: 'coach', name: 'Hana Kim', email: 'coach.kim@harbor.test' },
  { id: 'u6', org: 'harbor', role: 'athlete', name: 'Ava Chen', email: 'ava.chen@harbor.test', team: 'First team', position: 'Midfielder' },
];
// Sensitive health data: only staff of the athlete's own organisation, and the athlete, may read it.
const health = {
  u3: { heightCm: 183, weightKg: 84, injuryStatus: 'Cleared', notes: 'Left hamstring strain (resolved)' },
  u4: { heightCm: 188, weightKg: 102, injuryStatus: 'Modified training', notes: 'Shoulder rehab, no overhead pressing' },
  u6: { heightCm: 168, weightKg: 61, injuryStatus: 'Injured', notes: 'ACL reconstruction, week 14 of rehab' },
};
const exercises = [
  ['Back squat', 'Lower body', 'Barbell'], ['Front squat', 'Lower body', 'Barbell'], ['Romanian deadlift', 'Lower body', 'Barbell'],
  ['Trap bar deadlift', 'Lower body', 'Trap bar'], ['Bulgarian split squat', 'Lower body', 'Dumbbell'], ['Nordic hamstring curl', 'Lower body', 'Bodyweight'],
  ['Bench press', 'Upper body', 'Barbell'], ['Pull-up', 'Upper body', 'Bodyweight'], ['Landmine press', 'Upper body', 'Barbell'],
  ['Single-arm row', 'Upper body', 'Dumbbell'], ['Power clean', 'Power', 'Barbell'], ['Box jump', 'Power', 'Box'],
  ['Med ball scoop toss', 'Power', 'Medicine ball'], ['Copenhagen plank', 'Core', 'Bodyweight'], ['Pallof press', 'Core', 'Cable'],
].map(([name, category, equipment], i) => ({ id: `ex${i + 1}`, name, category, equipment }));
const programs = [
  { id: 'p1', org: 'north', name: 'Pre-season strength', weeks: 4, createdBy: 'u2',
    items: [{ exercise: 'ex1', sets: 4, reps: 5, tempo: '3-1-X-0' }, { exercise: 'ex3', sets: 3, reps: 8, tempo: '3-0-1-0' }, { exercise: 'ex8', sets: 3, reps: 6, tempo: '2-0-1-1' }] },
  { id: 'p2', org: 'harbor', name: 'ACL return to play, phase 2', weeks: 6, createdBy: 'u5',
    items: [{ exercise: 'ex5', sets: 3, reps: 10, tempo: '3-1-1-0' }, { exercise: 'ex14', sets: 3, reps: 20, tempo: 'hold' }] },
];
const assignments = [{ program: 'p1', athlete: 'u3', start: '2026-12-14' }, { program: 'p1', athlete: 'u4', start: '2026-12-14' }, { program: 'p2', athlete: 'u6', start: '2026-12-07' }];
const logs = [{ athlete: 'u3', program: 'p1', exercise: 'ex1', set: 1, weightKg: 120, reps: 5, rpe: 7, at: '2026-12-15' }];
const readiness = [];
const failed = new Map(); // email -> failed sign-in attempts
const tokens = new Map(); // bearer token -> user id
const sessions = new Map(); // browser session id -> user id
let seq = 3;

const byId = (id) => users.find((u) => u.id === id);
const ex = (id) => exercises.find((e) => e.id === id);
const staff = (u) => u.role === 'coach' || u.role === 'admin';
const orgAthletes = (org) => users.filter((u) => u.org === org && u.role === 'athlete');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function signIn(email, password) {
  const key = String(email || '').toLowerCase();
  if ((failed.get(key) || 0) >= 5) return { error: 'Account locked after 5 failed attempts. Try again in 15 minutes.', status: 423 };
  const u = users.find((x) => x.email === key);
  if (!u || password !== PASSWORD) { failed.set(key, (failed.get(key) || 0) + 1); return { error: 'Email or password is incorrect.', status: 401 }; }
  failed.delete(key);
  return { user: u };
}
function compliance(org) {
  return assignments.filter((a) => byId(a.athlete).org === org).map((a) => {
    const p = programs.find((x) => x.id === a.program);
    const prescribed = p.items.reduce((n, i) => n + i.sets, 0);
    const done = logs.filter((l) => l.athlete === a.athlete && l.program === p.id).length;
    return { athlete: byId(a.athlete).name, athleteId: a.athlete, program: p.name, prescribedSets: prescribed, completedSets: done, compliance: Math.round((done / prescribed) * 100) };
  });
}

// ── App ───────────────────────────────────────────────────────────────
const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.get('/health', (_req, res) => res.json({ status: 'ok', fixed: FIXED }));

// ── REST API (bearer tokens) ──────────────────────────────────────────
const api = express.Router();
api.post('/login', (req, res) => {
  const r = signIn(req.body?.email, req.body?.password);
  if (r.error) return res.status(r.status).json({ error: r.error });
  const token = crypto.randomBytes(24).toString('hex');
  tokens.set(token, r.user.id);
  res.json({ token, user: { id: r.user.id, name: r.user.name, role: r.user.role, org: r.user.org } });
});
api.use((req, res, next) => {
  const t = /^Bearer (\w+)$/.exec(req.get('authorization') || '')?.[1];
  const u = t && byId(tokens.get(t));
  if (!u) return res.status(401).json({ error: 'Sign in first.' });
  req.user = u; req.token = t; next();
});
api.post('/logout', (req, res) => {
  // PLANTED DEFECT 2 (session management): the token is not revoked, so it keeps working after logout.
  if (FIXED) tokens.delete(req.token);
  res.status(204).end();
});
api.get('/me', (req, res) => res.json({ id: req.user.id, name: req.user.name, role: req.user.role, org: req.user.org }));
api.get('/exercises', (req, res) => {
  const q = String(req.query.q || '').toLowerCase();
  res.json(exercises.filter((e) => !q || `${e.name} ${e.category} ${e.equipment}`.toLowerCase().includes(q)));
});
api.get('/programs', (req, res) => res.json(programs.filter((p) => p.org === req.user.org)));
api.post('/programs', (req, res) => {
  if (!staff(req.user)) return res.status(403).json({ error: 'Only coaches and admins can create programs.' });
  const { name, weeks, items } = req.body || {};
  if (!String(name || '').trim()) return res.status(400).json({ error: 'Program name is required.' });
  if (!(Number(weeks) >= 1 && Number(weeks) <= 52)) return res.status(400).json({ error: 'Weeks must be between 1 and 52.' });
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'Add at least one exercise.' });
  for (const i of items) {
    if (!ex(i.exercise)) return res.status(400).json({ error: `Unknown exercise ${i.exercise}.` });
    if (!(i.sets >= 1 && i.sets <= 10)) return res.status(400).json({ error: 'Sets must be between 1 and 10.' });
    if (!(i.reps >= 1 && i.reps <= 50)) return res.status(400).json({ error: 'Reps must be between 1 and 50.' });
  }
  const p = { id: `p${++seq}`, org: req.user.org, name: String(name).trim(), weeks: Number(weeks), createdBy: req.user.id, items };
  programs.push(p);
  res.status(201).json(p);
});
api.post('/programs/:id/assign', (req, res) => {
  if (!staff(req.user)) return res.status(403).json({ error: 'Only coaches and admins can assign programs.' });
  const p = programs.find((x) => x.id === req.params.id && x.org === req.user.org);
  if (!p) return res.status(404).json({ error: 'Program not found.' });
  const ids = Array.isArray(req.body?.athleteIds) ? req.body.athleteIds : [];
  const bad = ids.filter((id) => byId(id)?.org !== req.user.org || byId(id)?.role !== 'athlete');
  if (!ids.length || bad.length) return res.status(400).json({ error: 'Choose athletes from your own organisation.' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(req.body?.startDate || ''))) return res.status(400).json({ error: 'Start date must be YYYY-MM-DD.' });
  for (const id of ids) assignments.push({ program: p.id, athlete: id, start: req.body.startDate });
  res.json({ assigned: ids.length });
});
api.get('/athletes', (req, res) => {
  if (!staff(req.user)) return res.status(403).json({ error: 'Only staff can list athletes.' });
  res.json(orgAthletes(req.user.org).map((a) => ({ id: a.id, name: a.name, team: a.team, position: a.position })));
});
api.get('/athletes/:id', (req, res) => {
  const a = byId(req.params.id);
  if (!a || a.role !== 'athlete') return res.status(404).json({ error: 'Athlete not found.' });
  if (req.user.role === 'athlete' && req.user.id !== a.id) return res.status(403).json({ error: 'You can only see your own record.' });
  // PLANTED DEFECT 1 (cross-organisation access): staff are not checked against the athlete's organisation,
  // so a coach of one organisation can read another organisation's athlete health record.
  if (FIXED && staff(req.user) && a.org !== req.user.org) return res.status(404).json({ error: 'Athlete not found.' });
  res.json({ id: a.id, name: a.name, team: a.team, position: a.position, org: a.org, health: health[a.id] });
});
api.post('/workouts/log', (req, res) => {
  if (req.user.role !== 'athlete') return res.status(403).json({ error: 'Only athletes log workouts.' });
  const { program, exercise, set, weightKg, reps, rpe } = req.body || {};
  if (!assignments.some((a) => a.athlete === req.user.id && a.program === program)) return res.status(404).json({ error: 'Program not assigned to you.' });
  if (!(rpe >= 1 && rpe <= 10)) return res.status(400).json({ error: 'RPE must be between 1 and 10.' });
  if (!(reps >= 0 && reps <= 50) || !(weightKg >= 0 && weightKg <= 500)) return res.status(400).json({ error: 'Weight or reps out of range.' });
  const l = { athlete: req.user.id, program, exercise, set, weightKg, reps, rpe, at: new Date().toISOString().slice(0, 10) };
  logs.push(l);
  res.status(201).json(l);
});
api.post('/readiness', (req, res) => {
  if (req.user.role !== 'athlete') return res.status(403).json({ error: 'Only athletes submit check-ins.' });
  const { sleepHours, soreness, mood } = req.body || {};
  if (!(sleepHours >= 0 && sleepHours <= 24) || !(soreness >= 1 && soreness <= 5)) return res.status(400).json({ error: 'Sleep must be 0–24 hours and soreness 1–5.' });
  const r = { athlete: req.user.id, sleepHours, soreness, mood: String(mood || ''), at: new Date().toISOString().slice(0, 10) };
  readiness.push(r);
  res.status(201).json(r);
});
api.get('/reports/compliance', (req, res) => {
  if (!staff(req.user)) return res.status(403).json({ error: 'Only staff can see team reports.' });
  res.json(compliance(req.user.org));
});
app.use('/api', api);

// ── Web UI (session cookie) ───────────────────────────────────────────
const cookie = (req) => /(?:^|;\s*)ch_sid=(\w+)/.exec(req.get('cookie') || '')?.[1];
const current = (req) => byId(sessions.get(cookie(req)));
const css = `*{box-sizing:border-box}body{margin:0;font:16px/1.5 system-ui,Segoe UI,sans-serif;background:#f4f6f8;color:#14202b}
header{background:#0d2b3e;color:#fff;padding:12px 24px;display:flex;gap:20px;align-items:center;flex-wrap:wrap}header a{color:#fff;text-decoration:none}
header strong{font-size:18px;margin-right:auto}main{max-width:980px;margin:24px auto;padding:0 16px}
.card{background:#fff;border-radius:10px;padding:20px;margin-bottom:16px;box-shadow:0 1px 3px #0002}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:8px;border-bottom:1px solid #dde3ea}
label{display:block;font-weight:600;margin:10px 0 4px}input,select{font:inherit;padding:8px;border:1px solid #9aa8b5;border-radius:6px;width:100%;max-width:360px}
button{font:inherit;background:#1565c0;color:#fff;border:0;border-radius:6px;padding:10px 16px;margin-top:12px;cursor:pointer}
.msg{background:#e3f2e5;border-left:4px solid #2e7d32;padding:10px 14px}.err{background:#fdeaea;border-left:4px solid #c62828;padding:10px 14px}.muted{color:#52606d}`;
function page(req, title, body) {
  const u = current(req);
  const nav = !u ? '' : u.role === 'athlete'
    ? '<a href="/dashboard">Dashboard</a><a href="/workout">Today\'s workout</a><a href="/readiness">Readiness</a>'
    : '<a href="/dashboard">Dashboard</a><a href="/programs">Programs</a><a href="/athletes">Athletes</a><a href="/exercises">Exercise library</a><a href="/reports">Reports</a>';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Coach Hub</title><style>${css}</style></head>
<body><header><strong>Coach Hub</strong><nav style="display:flex;gap:16px;flex-wrap:wrap">${nav}</nav>${u ? `<span class="muted" style="color:#cfe0ec">${esc(u.name)} · ${esc(orgs[u.org].name)}</span><form method="post" action="/logout" style="margin:0"><button style="margin:0;background:#2f4f66">Sign out</button></form>` : ''}</header>
<main><h1>${esc(title)}</h1>${body}</main></body></html>`;
}
const need = (roles) => (req, res, next) => {
  const u = current(req);
  if (!u) return res.redirect('/login');
  if (roles && !roles.includes(u.role)) return res.status(403).send(page(req, 'Access denied', '<p class="err">You do not have permission to open this page.</p>'));
  req.user = u; next();
};

app.get('/', (req, res) => res.redirect(current(req) ? '/dashboard' : '/login'));
app.get('/login', (req, res) => res.send(page(req, 'Sign in', `<form class="card" method="post" action="/login">
  ${req.query.error ? `<p class="err" role="alert">${esc(req.query.error)}</p>` : ''}
  <label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required>
  <label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required>
  <button type="submit">Sign in</button></form>`)));
app.post('/login', (req, res) => {
  const r = signIn(req.body.email, req.body.password);
  if (r.error) return res.redirect(`/login?error=${encodeURIComponent(r.error)}`);
  const sid = crypto.randomBytes(18).toString('hex');
  sessions.set(sid, r.user.id);
  res.setHeader('set-cookie', `ch_sid=${sid}; HttpOnly; SameSite=Lax; Path=/`);
  res.redirect('/dashboard');
});
app.post('/logout', (req, res) => { sessions.delete(cookie(req)); res.setHeader('set-cookie', 'ch_sid=; Max-Age=0; Path=/'); res.redirect('/login'); });

app.get('/dashboard', need(), (req, res) => {
  const u = req.user;
  if (u.role === 'athlete') {
    const a = assignments.find((x) => x.athlete === u.id);
    const p = a && programs.find((x) => x.id === a.program);
    return res.send(page(req, `Welcome, ${u.name.split(' ')[0]}`, `<div class="card"><h2>Today</h2>${p ? `<p>${esc(p.name)} · started ${esc(a.start)}</p><a href="/workout">Open today's workout</a>` : '<p>No program assigned yet.</p>'}</div>
      <div class="card"><h2>Readiness</h2><p>Tell your coach how you feel before training.</p><a href="/readiness">Complete check-in</a></div>`));
  }
  const rows = compliance(u.org);
  res.send(page(req, `${orgs[u.org].name}`, `<div class="card"><h2>Team overview</h2><p>${orgAthletes(u.org).length} athletes · ${programs.filter((p) => p.org === u.org).length} programs · ${rows.length} active assignments</p></div>
    <div class="card"><h2>Recent check-ins</h2>${readiness.filter((r) => byId(r.athlete).org === u.org).map((r) => `<p>${esc(byId(r.athlete).name)}: sleep ${esc(r.sleepHours)} h, soreness ${esc(r.soreness)}/5</p>`).join('') || '<p class="muted">No check-ins yet today.</p>'}</div>`));
});
app.get('/exercises', need(['coach', 'admin']), (req, res) => {
  const q = String(req.query.q || '').toLowerCase();
  const list = exercises.filter((e) => !q || `${e.name} ${e.category} ${e.equipment}`.toLowerCase().includes(q));
  res.send(page(req, 'Exercise library', `<form class="card" method="get"><label for="q">Search exercises</label><input id="q" name="q" value="${esc(req.query.q || '')}"><button>Search</button></form>
    <div class="card"><p>${list.length} exercises</p><table><thead><tr><th>Exercise</th><th>Category</th><th>Equipment</th></tr></thead><tbody>${list.map((e) => `<tr><td>${esc(e.name)}</td><td>${esc(e.category)}</td><td>${esc(e.equipment)}</td></tr>`).join('')}</tbody></table></div>`));
});
app.get('/programs', need(['coach', 'admin']), (req, res) => {
  const list = programs.filter((p) => p.org === req.user.org);
  res.send(page(req, 'Programs', `${req.query.saved ? `<p class="msg" role="status">Program "${esc(req.query.saved)}" saved.</p>` : ''}<p><a href="/programs/new">New program</a></p>
    <div class="card"><table><thead><tr><th>Program</th><th>Weeks</th><th>Exercises</th></tr></thead><tbody>${list.map((p) => `<tr><td><a href="/programs/${p.id}">${esc(p.name)}</a></td><td>${p.weeks}</td><td>${p.items.length}</td></tr>`).join('')}</tbody></table></div>`));
});
app.get('/programs/new', need(['coach', 'admin']), (req, res) => res.send(page(req, 'New program', `<form class="card" method="post" action="/programs">
  ${req.query.error ? `<p class="err" role="alert">${esc(req.query.error)}</p>` : ''}
  <label for="name">Program name</label><input id="name" name="name">
  <label for="weeks">Weeks</label><input id="weeks" name="weeks" type="number" value="4">
  <label for="exercise">Exercise</label><select id="exercise" name="exercise">${exercises.map((e) => `<option value="${e.id}">${esc(e.name)}</option>`).join('')}</select>
  <label for="sets">Sets</label><input id="sets" name="sets" type="number" value="3">
  <label for="reps">Reps</label><input id="reps" name="reps" type="number" value="8">
  <label for="tempo">Tempo</label><input id="tempo" name="tempo" placeholder="3-1-X-0">
  <button type="submit">Save program</button></form>`)));
app.post('/programs', need(['coach', 'admin']), (req, res) => {
  const name = String(req.body.name || '').trim(); const weeks = Number(req.body.weeks); const sets = Number(req.body.sets); const reps = Number(req.body.reps);
  const error = !name ? 'Program name is required.' : !(weeks >= 1 && weeks <= 52) ? 'Weeks must be between 1 and 52.' : !(sets >= 1 && sets <= 10) ? 'Sets must be between 1 and 10.' : !(reps >= 1 && reps <= 50) ? 'Reps must be between 1 and 50.' : '';
  if (error) return res.redirect(`/programs/new?error=${encodeURIComponent(error)}`);
  programs.push({ id: `p${++seq}`, org: req.user.org, name, weeks, createdBy: req.user.id, items: [{ exercise: req.body.exercise, sets, reps, tempo: String(req.body.tempo || '') }] });
  res.redirect(`/programs?saved=${encodeURIComponent(name)}`);
});
app.get('/programs/:id', need(['coach', 'admin']), (req, res) => {
  const p = programs.find((x) => x.id === req.params.id && x.org === req.user.org);
  if (!p) return res.status(404).send(page(req, 'Not found', '<p class="err">Program not found.</p>'));
  res.send(page(req, p.name, `${req.query.assigned ? `<p class="msg" role="status">Assigned to ${esc(req.query.assigned)} athlete(s).</p>` : ''}
    <div class="card"><table><thead><tr><th>Exercise</th><th>Sets</th><th>Reps</th><th>Tempo</th></tr></thead><tbody>${p.items.map((i) => `<tr><td>${esc(ex(i.exercise)?.name)}</td><td>${i.sets}</td><td>${i.reps}</td><td>${esc(i.tempo)}</td></tr>`).join('')}</tbody></table></div>
    <form class="card" method="post" action="/programs/${p.id}/assign"><h2>Assign to athletes</h2>
      ${orgAthletes(req.user.org).map((a) => `<label style="font-weight:400"><input type="checkbox" name="athlete" value="${a.id}" style="width:auto"> ${esc(a.name)}</label>`).join('')}
      <label for="start">Start date</label><input id="start" name="start" type="date" value="2026-12-21"><button type="submit">Assign program</button></form>`));
});
app.post('/programs/:id/assign', need(['coach', 'admin']), (req, res) => {
  const ids = [].concat(req.body.athlete || []).filter((id) => byId(id)?.org === req.user.org);
  for (const id of ids) assignments.push({ program: req.params.id, athlete: id, start: req.body.start });
  res.redirect(`/programs/${req.params.id}?assigned=${ids.length}`);
});
app.get('/athletes', need(['coach', 'admin']), (req, res) => res.send(page(req, 'Athletes', `<div class="card"><table><thead><tr><th>Athlete</th><th>Team</th><th>Position</th><th>Status</th></tr></thead><tbody>
  ${orgAthletes(req.user.org).map((a) => `<tr><td><a href="/athletes/${a.id}">${esc(a.name)}</a></td><td>${esc(a.team)}</td><td>${esc(a.position)}</td><td>${esc(health[a.id]?.injuryStatus)}</td></tr>`).join('')}</tbody></table></div>`)));
app.get('/athletes/:id', need(['coach', 'admin']), (req, res) => {
  const a = byId(req.params.id);
  if (!a || a.role !== 'athlete' || a.org !== req.user.org) return res.status(404).send(page(req, 'Not found', '<p class="err">Athlete not found.</p>'));
  const h = health[a.id];
  res.send(page(req, a.name, `<div class="card"><p>${esc(a.team)} · ${esc(a.position)}</p><p>Injury status: <strong>${esc(h.injuryStatus)}</strong></p><p>${esc(h.notes)}</p><p class="muted">Height ${h.heightCm} cm · weight ${h.weightKg} kg</p></div>`));
});
app.get('/workout', need(['athlete']), (req, res) => {
  const a = assignments.find((x) => x.athlete === req.user.id);
  const p = a && programs.find((x) => x.id === a.program);
  if (!p) return res.send(page(req, "Today's workout", '<p>No program assigned yet.</p>'));
  res.send(page(req, "Today's workout", `${req.query.logged ? '<p class="msg" role="status">Set logged.</p>' : ''}${req.query.error ? `<p class="err" role="alert">${esc(req.query.error)}</p>` : ''}<p>${esc(p.name)}</p>
    ${p.items.map((i, n) => `<form class="card" method="post" action="/workout/log"><h2>${esc(ex(i.exercise)?.name)}</h2><p class="muted">${i.sets} × ${i.reps} · tempo ${esc(i.tempo)}</p>
      <input type="hidden" name="program" value="${p.id}"><input type="hidden" name="exercise" value="${i.exercise}">
      <label for="w${n}">Weight (kg)</label><input id="w${n}" name="weightKg" type="number" step="0.5">
      <label for="r${n}">Reps</label><input id="r${n}" name="reps" type="number" value="${i.reps}">
      <label for="e${n}">RPE</label><input id="e${n}" name="rpe" type="number" min="1" max="10">
      <button type="submit">Log set</button></form>`).join('')}`));
});
app.post('/workout/log', need(['athlete']), (req, res) => {
  const rpe = Number(req.body.rpe); const reps = Number(req.body.reps); const weightKg = Number(req.body.weightKg);
  if (!(rpe >= 1 && rpe <= 10)) return res.redirect(`/workout?error=${encodeURIComponent('RPE must be between 1 and 10.')}`);
  logs.push({ athlete: req.user.id, program: req.body.program, exercise: req.body.exercise, set: 1, weightKg, reps, rpe, at: new Date().toISOString().slice(0, 10) });
  res.redirect('/workout?logged=1');
});
app.get('/readiness', need(['athlete']), (req, res) => res.send(page(req, 'Readiness check-in', `<form class="card" method="post" action="/readiness">
  ${req.query.done ? '<p class="msg" role="status">Check-in sent to your coach.</p>' : ''}
  <label for="sleep">Hours of sleep</label><input id="sleep" name="sleepHours" type="number" step="0.5" value="8">
  <p><strong>Soreness (1 = none, 5 = very sore)</strong></p>
  ${FIXED ? '<label for="soreness" class="muted">Soreness</label><input id="soreness" name="soreness" type="range" min="1" max="5" value="2">'
    // PLANTED DEFECT 3 (accessibility): the slider has no programmatic label, so screen readers announce it without a name.
    : '<input id="soreness" name="soreness" type="range" min="1" max="5" value="2">'}
  <label for="mood">Mood</label><select id="mood" name="mood"><option>Great</option><option selected>Good</option><option>Tired</option><option>Stressed</option></select>
  <button type="submit">Submit check-in</button></form>`)));
app.post('/readiness', need(['athlete']), (req, res) => {
  readiness.push({ athlete: req.user.id, sleepHours: Number(req.body.sleepHours), soreness: Number(req.body.soreness), mood: req.body.mood, at: new Date().toISOString().slice(0, 10) });
  res.redirect('/readiness?done=1');
});
app.get('/reports', need(['coach', 'admin']), (req, res) => res.send(page(req, 'Prescribed vs actual', `<div class="card"><table><thead><tr><th>Athlete</th><th>Program</th><th>Prescribed sets</th><th>Completed sets</th><th>Compliance</th></tr></thead><tbody>
  ${compliance(req.user.org).map((r) => `<tr><td>${esc(r.athlete)}</td><td>${esc(r.program)}</td><td>${r.prescribedSets}</td><td>${r.completedSets}</td><td>${r.compliance}%</td></tr>`).join('')}</tbody></table></div>`)));

app.listen(PORT, () => console.log(`Coach Hub on http://localhost:${PORT}${FIXED ? ' (planted defects fixed)' : ' (with 3 planted defects)'}`));
