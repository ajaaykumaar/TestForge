import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MASK, makeRedactor, redactDeep, secretValues } from '../src/lib/redact';

describe('secret redaction in run output', () => {
  it('masks vault secrets and environment passwords, but not usernames or emails', () => {
    const values = secretValues(
      { TF_COACH_USER: 'coach@club.test', TF_COACH_PASSWORD: 'Train-2026!', API_TOKEN: 'tok_123456', PIN: 'abc' },
      { TF_ADMIN_USER: 'admin@x.test', TF_ADMIN_PASS: 'Admin-pass-1', BASE_URL: 'http://localhost:4200', TF_WORKERS: '2' },
    );
    assert.deepEqual(values.sort(), ['Admin-pass-1', 'Train-2026!', 'tok_123456'].sort());
  });
  it('replaces the plain and JSON-escaped forms, longest first', () => {
    const r = makeRedactor(['pa"ss-word', 'zzzz']);
    assert.equal(r('Fill "pa"ss-word"'), `Fill "${MASK}"`);
    assert.equal(r('{"password":"pa\\"ss-word"}'), `{"password":"${MASK}"}`);
    assert.equal(r('no secrets here'), 'no secrets here');
  });
  it('masks every string in a reporter event and keeps untouched objects as they are', () => {
    const r = makeRedactor(['Train-2026!']);
    const ev = { type: 'step:begin', title: 'Fill "Train-2026!"', location: { file: 'a.ts', line: 3 }, errors: [{ message: 'typed Train-2026!' }] };
    const out = redactDeep(ev, r);
    assert.equal(out.title, `Fill "${MASK}"`);
    assert.equal(out.errors[0].message, `typed ${MASK}`);
    assert.equal(out.location, ev.location);
    const clean = { type: 'test:begin', title: 'ok' };
    assert.equal(redactDeep(clean, r), clean);
  });
  it('does nothing when there are no secrets', () => {
    assert.equal(makeRedactor([])('Fill "x"'), 'Fill "x"');
  });
});
