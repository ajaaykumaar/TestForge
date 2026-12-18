// Coach Hub API load test (NFR-3: p95 < 500 ms, error rate < 1 % at 20 concurrent users).
// A coach signs in once in setup(); every virtual user then works through the coach's busiest API calls.
// TestForge passes BASE_URL and the load as TF_VUS, TF_DURATION and TF_RAMP_UP (seconds).
import http from 'k6/http';
import { check, group, sleep } from 'k6';

const BASE = (__ENV.BASE_URL || 'http://localhost:4200').replace(/\/+$/, '');
const VUS = Number(__ENV.TF_VUS || 20);
const DURATION = Number(__ENV.TF_DURATION || 60);
const RAMP = Math.min(Number(__ENV.TF_RAMP_UP || 10), DURATION - 1);

export const options = {
  scenarios: {
    coach_day: {
      executor: 'ramping-vus', startVUs: 1, gracefulRampDown: '5s',
      stages: [{ duration: `${RAMP}s`, target: VUS }, { duration: `${DURATION - RAMP}s`, target: VUS }],
    },
  },
  thresholds: { http_req_duration: ['p(95)<500'], http_req_failed: ['rate<0.01'] },
};

export function setup() {
  const res = http.post(`${BASE}/api/login`, JSON.stringify({ email: __ENV.TF_COACH_USER, password: __ENV.TF_COACH_PASSWORD }),
    { headers: { 'Content-Type': 'application/json' }, tags: { name: 'POST /api/login' } });
  check(res, { 'signed in': (r) => r.status === 200 });
  return { token: res.json('token') };
}

export default function (data) {
  const params = (name) => ({ headers: { Authorization: `Bearer ${data.token}`, 'Content-Type': 'application/json' }, tags: { name } });
  group('Coach opens the program builder', () => {
    const ex = http.get(`${BASE}/api/exercises?q=squat`, params('GET /api/exercises'));
    check(ex, { 'exercises 200': (r) => r.status === 200, 'finds Back squat': (r) => r.body.includes('Back squat') });
    const pr = http.get(`${BASE}/api/programs`, params('GET /api/programs'));
    check(pr, { 'programs 200': (r) => r.status === 200 });
  });
  group('Coach checks the team', () => {
    check(http.get(`${BASE}/api/athletes`, params('GET /api/athletes')), { 'athletes 200': (r) => r.status === 200 });
    check(http.get(`${BASE}/api/reports/compliance`, params('GET /api/reports/compliance')), { 'report 200': (r) => r.status === 200 });
  });
  sleep(1);
}
