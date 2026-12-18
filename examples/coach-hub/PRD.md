# Coach Hub — Product Requirements (v1.0)

Coach Hub is a strength-and-conditioning platform. Coaches build training programs, assign them to athletes and follow
compliance. Athletes log workouts and readiness check-ins from their phone. Each customer is an **organisation**
(a university athletics department, a club, a gym); its data must never be visible to another organisation.

Roles: **Org admin**, **Coach**, **Athlete**.

## 1. Functional requirements

### Sign-in and sessions
- FR-1.1 A user signs in with email and password and lands on a dashboard for their organisation.
- FR-1.2 A wrong email or password shows "Email or password is incorrect." and does not reveal which one was wrong.
- FR-1.3 After 5 failed attempts the account is locked for 15 minutes (HTTP 423 from the API).
- FR-1.4 Signing out ends the browser session and revokes the API token; a revoked token returns 401.

### Exercise library
- FR-2.1 Coaches can search the exercise library by name, category or equipment.

### Program builder
- FR-3.1 A coach creates a program with a name, a length in weeks (1–52) and exercises with sets (1–10), reps (1–50) and tempo.
- FR-3.2 A program without a name is rejected with "Program name is required."
- FR-3.3 Only coaches and org admins can create programs; athletes get 403.

### Assigning programs
- FR-4.1 A coach assigns a program to one or more athletes of their own organisation with a start date.
- FR-4.2 Athletes of another organisation cannot be assigned (400).

### Workout logging
- FR-5.1 An athlete sees today's workout with the prescribed sets, reps and tempo.
- FR-5.2 An athlete logs weight, reps and RPE (1–10) per set; RPE outside 1–10 is rejected.

### Readiness check-ins
- FR-6.1 An athlete submits sleep hours, soreness (1–5) and mood before training; the coach sees it on the dashboard.

### Reporting
- FR-7.1 Coaches see prescribed vs completed sets and compliance % per athlete.

### Athlete records
- FR-8.1 Staff see the injury status and health notes of athletes in **their own organisation only**.
- FR-8.2 An athlete sees only their own record.

## 2. Non-functional requirements

- NFR-1 Security: every API call is authorised by role and organisation; cross-organisation access to athlete
  health data returns 404. (SOC 2 CC6.1 logical access; health data handled as HIPAA-sensitive.)
- NFR-2 Security: the web app passes an OWASP ZAP baseline scan with no high-risk alerts.
- NFR-3 Performance: p95 response time under 500 ms for the program and exercise APIs at 20 concurrent users,
  error rate under 1 %.
- NFR-4 Accessibility: every page meets WCAG 2.2 AA (form controls have labels, contrast, keyboard use).
- NFR-5 Compatibility: Chrome, Firefox and Safari on desktop; Chrome on Android and Safari on iPhone.
- NFR-6 Usability: the athlete workout and check-in pages work one-handed on a 390 px wide phone screen.

## 3. Release exit criteria
- 95 % of in-scope test cases pass; all executed.
- No open critical defects; at most 2 open major defects.
- No high-risk security alerts.
