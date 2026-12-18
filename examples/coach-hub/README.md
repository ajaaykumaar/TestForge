# Coach Hub: a sample system under test

Coach Hub is a small strength-and-conditioning platform used to show TestForge end to end. It has two organisations,
three roles (org admin, coach, athlete), a program builder with tempo, assignments, athlete workout logging with RPE,
readiness check-ins, prescribed-vs-actual reports, athlete health records and a bearer-token REST API.
It is modelled on public descriptions of coaching platforms and is not affiliated with any company.

```
node examples/coach-hub/server.mjs            # http://localhost:4200, with 3 planted defects
COACH_HUB_FIXED=1 node examples/coach-hub/server.mjs   # the same app with the defects fixed
```

Every user's password is `Train-2026!` (a local sample only):
`maya.admin@northside.test` (org admin), `coach.rivera@northside.test` (coach), `jordan.lee@northside.test` and
`sam.ortiz@northside.test` (athletes) at Northside University Athletics; `coach.kim@harbor.test` (coach) and
`ava.chen@harbor.test` (athlete) at Harbor City FC.

## Planted defects

Search `server.mjs` for "PLANTED DEFECT":

1. Cross-organisation access: `GET /api/athletes/:id` lets a coach read another organisation's athlete health record.
2. Session management: `POST /api/logout` does not revoke the bearer token.
3. Accessibility: the readiness soreness slider has no label.

## The TestForge project

- [PRD.md](PRD.md): the requirements, loaded into TestForge's requirement analysis.
- [framework/projects/coach-hub/features](../../framework/projects/coach-hub/features): the 30 automated test cases
  (Gherkin), generated from TestForge's test repository: smoke, regression, end-to-end, API, data-driven,
  security (RBAC, cross-organisation, lockout, token revocation), accessibility (WCAG 2.2 AA) and visual.
- [framework/projects/coach-hub/steps/coach-hub.steps.ts](../../framework/projects/coach-hub/steps/coach-hub.steps.ts):
  project step code (API sign-in per role, lockout attempts, visual baselines). Everything else uses the shared step library.
- [framework/projects/coach-hub/perf](../../framework/projects/coach-hub/perf): the k6 API load test and the JMeter plan.

To run it, create a project with id `coach-hub` and base URL `http://localhost:4200`, an environment for that URL,
and the secrets `TF_COACH_USER`, `TF_COACH_PASSWORD`, `TF_ATHLETE_USER`, `TF_ATHLETE_PASSWORD`, `TF_RIVALCOACH_USER`
(`coach.kim@harbor.test`), `TF_RIVALCOACH_PASSWORD`, `TF_LOCKOUT_USER` (any unused address, e.g. `locked.out@northside.test`)
and `TF_WRONG_PASSWORD` (any wrong password). Against the defective build, a full run fails exactly the three cases
that cover the planted defects; the first run also records the two visual baselines.
