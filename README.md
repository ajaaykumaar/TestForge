# TestForge QA

A QA workspace for web and mobile teams. You generate test cases, validate them, run them as Cucumber scenarios on real browsers and devices, heal the ones that break, log bugs and sign off stories. A separate Admin console manages people, access, assignments and progress across every project.

- **Web projects:** Playwright runs the scenarios in Chromium, Firefox, WebKit, Chrome, Edge and emulated phones and tablets. Scripts can be exported for Selenium (Java), Cypress and WebdriverIO.
- **Mobile projects:** Appium runs them on Android emulators and devices, iOS simulators and devices, or BrowserStack.
- **Cucumber everywhere:** test cases are Gherkin scenarios, stored in a test case repository and bound to a shared step library (playwright-bdd).
- **Boards:**
  - Import epics and stories from Jira or GitHub Issues.
  - File bugs, close and reopen tickets with evidence.
  - Assign stories, and have the assignment written back to the board.
- **AI:** generation, healing and a chat assistant. Supported providers are Claude, GitHub Copilot (GitHub Models), Gemini, Grok, OpenAI, Azure OpenAI, Mistral, OpenRouter and local Ollama.

## About the author

**Ajaykumar R. Yadav** · [LinkedIn](https://www.linkedin.com/in/ajaykumar-yadav-4784b122)

I am a QA engineer with **13 years of experience in manual and automation testing**. I built TestForge with Claude Code to show how I use AI tools across the whole testing cycle. AI generates the test plan and the test cases and runs them; I review, approve and sign off.

**What this repository shows**

- **Playwright automation, built from scratch.** TypeScript with Cucumber BDD (playwright-bdd): a shared step library, plus UI, API, data-driven and accessibility scenarios that run across browsers and emulated devices.
- **AI-assisted QA with Claude:**
  - Test plans generated from requirement documents (PRD, BRD, FRD).
  - Test cases generated from those plans and from Jira or GitHub stories.
  - Scenarios validated against the step library before they run.
  - Failures analysed and broken locators healed, with every change reviewed by a person.
- **The full QA process in one place:** requirements → test cases → automated and manual execution → defects → release sign-off, with traceability from each story to its results.
- **CI-ready delivery:** suites go to GitHub as pull requests, and GitHub Actions runs them as a gate on each change.

**Experience**

- **Manual testing:** test planning, test case design, execution and defect tracking across 13 years of projects.
- **Playwright:** hands-on, framework-level. The framework in this repository is my own work.
- **Selenium:** at Capgemini I worked on client projects that used Selenium frameworks the QA Center of Excellence (CoE) team had already built.
- **Other tools:** TestForge can export a suite as a Selenium, Cypress or WebdriverIO project, and CI checks that those exports compile. My own framework-building experience is in Playwright.

## Walkthrough videos

Two end-to-end recordings of the app with sample data, with captions explaining each step. Click an image to open its video (WebM: plays in Chrome, Edge, Firefox and VLC).

| Admin (1 min 26 s) | QA engineer (2 min 1 s) |
|---|---|
| [![Admin walkthrough](docs/videos/admin-walkthrough.png)](docs/videos/admin-walkthrough.webm) | [![QA engineer walkthrough](docs/videos/qa-engineer-walkthrough.png)](docs/videos/qa-engineer-walkthrough.webm) |
| Adds a QA engineer and gives them access to a project, assigns a story with a due date, sets up single sign-on, runs the connection checks and reviews the audit log. Then goes through project settings, integrations, releases and reports. | Signs in as the engineer the admin just added and finds the assigned story under My tasks. Turns a PRD into a test plan with draft test cases, then runs the validator and a Playwright test run against the demo app. Finishes with a manual run, a bug report, release progress and traceability. |

## Screenshots

The screenshots below use sample data: a demo storefront tested by a small QA team.

| | |
|---|---|
| **Dashboard:** pass rate, failures, recent runs and team workload for a project.<br>![Dashboard](docs/screenshots/dashboard.png) | **Test plan from a PRD:** requirements extracted, gaps raised for the BA / PO, and draft test cases generated. The plan downloads as Excel or Markdown.<br>![Test plan generated from a PRD](docs/screenshots/test-plan-from-prd.png) |
| **Test case:** manual steps and the Gherkin scenario side by side, checked by the validator, with the last automated and manual results.<br>![Test case editor](docs/screenshots/test-case-editor.png) | **Validator:** every scenario is checked for syntax, structure and step bindings before it can run or reach a pull request.<br>![Validator](docs/screenshots/validator.png) |
| **Automated run:** Playwright + Cucumber results per test, with each step and its timing.<br>![Run detail](docs/screenshots/run-detail.png) | **Manual execution:** pass, fail or block each step, add notes and link a defect.<br>![Manual execution](docs/screenshots/manual-execution.png) |
| **Release sign-off:** test cycle progress against exit criteria, sign-off with a waiver and its evidence.<br>![Release sign-off](docs/screenshots/release-sign-off.png) | **Traceability:** each story linked to its test cases, their automated and manual results, and open defects.<br>![Traceability](docs/screenshots/traceability.png) |
| **Reports & coverage:** results per day, coverage by type of testing, top failing cases and defects by severity.<br>![Reports](docs/screenshots/reports.png) | **Admin console:** projects, people, runs and pass rate across the team.<br>![Admin overview](docs/screenshots/admin-overview.png) |
| **Team & access:** roles, project access, assigned stories and activity per person.<br>![Team and access](docs/screenshots/admin-team.png) | |

## Quick start

```bash
npm run setup          # install dependencies + Playwright browsers
npm start              # QA workspace on http://localhost:4000, Admin console on http://localhost:4001
npm run demo           # optional sample app to test against, on http://localhost:4100
```

1. Open http://localhost:4000 **on the server machine**. Create the administrator account.
   - From another machine, or inside Docker, the setup form asks for the `TF_API_TOKEN` value as a setup token.
2. Create a project. Choose the type of app (**Web**, **Android** or **iOS**), then the tool, the language, the types of testing and the board. Mobile projects always use Appium.
3. Open the Admin console on port 4001. Add your QA engineers and viewers, and choose which projects each one can open.

Set `TF_SECRET_KEY` (32+ characters) in `.env` before storing any credentials, and keep it stable. Secrets are encrypted with it.

## Ports

| Port | What | Who |
|---|---|---|
| `PORT` (4000) | QA workspace, REST API, WebSocket | everyone with an account |
| `TF_ADMIN_PORT` (4001) | Admin console (same API and sessions) | admins only. Every API call on this port is refused for other roles. |
| 4100 | Demo app (optional) | — |

## Roles

| Role | Can |
|---|---|
| **Viewer** | Read everything in the projects they can open. |
| **QA engineer** | Everything a viewer can, plus: <br>• generate, edit and review cases, and run the validator <br>• execute (automated and manual), heal, log and file bugs, close tickets <br>• import stories, raise PRs, run exploratory sessions and manage QA agents |
| **Admin** | Everything, plus: people and access, integrations, AI accounts, environments and secrets, and the Admin console. |

- **Project access is enforced on every route.** That includes run details, live frames, artifacts and traces. A QA engineer who cannot open a project gets a 404 for its runs.
- **Personal API tokens** (`tfp_…`, under *Settings › My account & API tokens*) carry the user's role. Use them for the MCP server and scripts.
- **Service tokens** (`TF_API_TOKEN`, `TF_RUNNER_TOKEN`, `TF_VIEWER_TOKEN`, `TF_ACCESS_TOKENS`) are for CI.
- **Audit log:** every change is recorded with who made it and from which IP, including denied attempts. View it in Admin › Audit log.

## The workspace

The left navigation adapts to the project's type and to your role. Pages fit the window: lists and panels scroll inside themselves, and details open in drawers.

| Section | Pages |
|---|---|
| Overview | Dashboard, **My tasks** (assigned stories, cases to review, manual cases to run, my defects) |
| Requirements | **Backlog** (epics and stories from Jira / GitHub, with test coverage for each story), **PRD / BRD / FRD upload** (choose web or mobile, analyse, turn into cases) |
| Web testing | **Generate test cases › Validate cases & scripts › Execute › Raise PR** |
| Mobile testing › Android / iOS | **Devices** (targets, app builds, managed Appium), then the same four steps |
| Quality | Test repository, Manual execution, Runs & live trace, Self-healing, Defects, Exploratory testing |
| Insights | Reports & coverage, Traceability (coverage matrix + story sign-off), Flaky tests (with quarantine) |
| QA agents | Agents, Schedules |
| Infrastructure | Environments & secrets, Device lab |
| Settings | Jira & GitHub, AI accounts, Exports & API collection, Project settings, My account & API tokens |

**AI chat** (top right, `Ctrl+I`): an assistant that sees the project's live state.
- It knows the latest runs, failing cases, open defects and stories.
- It can suggest actions: open a page, run cases, generate cases for an area, analyse a failure for healing, or log a bug.
- Nothing runs until you click the action, and starting a run asks you to confirm.

### Workflow

1. **Generate test cases.** Sources:
   - a story from the board, with its acceptance criteria;
   - an uploaded PRD, BRD or FRD;
   - an area of the product.

   You can generate by type: smoke, sanity, regression, E2E, API, accessibility, visual, performance or security. Each case is stored as a Cucumber scenario tagged with its id, type, story and priority. Generated cases start as **draft** until someone reviews them.
2. **Validate** with the Test validator, which checks:
   - Gherkin syntax and structure, and the quality of the content;
   - that every step binds to a step definition;
   - that the step code compiles, specs generate and Playwright discovers them (the "deep" option).
3. **Execute:**
   - **Scope:** all cases, by type, or picked cases.
   - **Web:** pick a target environment, browsers and emulated devices.
   - **Mobile:** pick an app build and devices.
   - **Results:** each case gets a pass/fail result, with steps, screenshots, video, a trace, and a live view while it runs.
4. **Raise PR.** The PR is gated on a passing validation newer than the feature files. Features and step definitions are committed to `testforge/<project>/<branch>`. TestForge never pushes to the default branch.

After execution:

- **Self-healing:**
  - Failures are classified (locator, assertion, timeout, environment).
  - For locator failures, a rules healer proposes a fix from the accessibility snapshot of the page at failure time. AI is the fallback.
  - When you approve a fix, the case is updated, a verification run starts, and the fix can be reverted.
- **Defects:**
  - Log them from a failed run, a manual step, an exploratory finding or by hand.
  - Report steps are the ones actually executed.
  - File them to Jira or GitHub, sync their status, then close them as verified or reopen them.
- **Story sign-off:** close or reopen a ticket with an evidence table of the case results. A story with failing or unexecuted cases warns before closing.

### QA agents

An agent is a saved test pass for a project, for example "smoke every hour" or "full regression nightly on three browsers".

- **What it runs:**
  - **Scope:** types of testing, optional tag filter, browsers or devices.
  - **Pipeline:** preflight, run, triage (failed cases are re-run once to separate flaky from real failures), performance tests, quality gates.
  - **Schedule:** a cron expression and time zone.
- **Controls:** enable and disable it, run it now, abort it, and see each execution's pipeline live.

### Exploratory testing

The explorer is a seeded crawler and form fuzzer. It can run signed out, as a customer or as an admin.

- **It reports:** console errors, failed requests, broken links, accessibility violations and slow pages.
- **Seeds:** a session can be replayed with its seed.
- **Read-only environments** never get destructive actions.
- **Findings** become defects with one click.

### Performance testing

*Quality › Performance* holds the project's load tests. Each one is a **k6** script or a **JMeter** plan saved under `framework/projects/<id>/perf`, so it goes out with the project's pull requests.

- **Creating a test:**
  - generate a k6 script from the project's API test cases (their "I send a GET request to …" steps);
  - upload a k6 script (`.js`) or a JMeter plan (`.jmx`);
  - or start from a template.
- **Load:** virtual users, duration and ramp-up. They reach k6 as `TF_VUS`, `TF_DURATION` and `TF_RAMP_UP`, and JMeter as `-Jthreads`, `-Jduration` and `-Jrampup`. The target reaches k6 as `BASE_URL`, and JMeter as `-Jprotocol`, `-Jhost`, `-Jport` and `-Jbase_path`.
- **Thresholds:** p95 response time, error rate and minimum throughput. A crossed threshold fails the run. A k6 script's own thresholds count too.
- **Results:** for each run TestForge shows:
  - the percentiles, the error rate and the throughput;
  - statistics for each request;
  - throughput and response time over the run;
  - the tool's own HTML report (the k6 dashboard or the JMeter dashboard).

  The test's page charts the p95 and the error rate across runs.
- **Runs:** load tests run one at a time. A QA agent's **Performance** step runs the tests you pick after the functional suites.
- **Tools:** *Infrastructure › Test tools* shows whether k6, Java, JMeter and ZAP were found on the server. The Docker image includes all of them. Elsewhere, set `TF_K6_PATH`, `TF_JAVA_PATH` (or `JAVA_HOME`) and `TF_JMETER_HOME`.

A JMeter plan can contain Groovy code, so uploading and editing performance tests needs the QA engineer role, the same role that edits step definitions.

### Accessibility, security and API collections

- **Accessibility steps** (axe-core) for Cucumber cases. Every audit attaches its violations to the run report.

  | Step | Fails on |
  |---|---|
  | `Then the page should have no serious accessibility violations` | serious or critical violations |
  | `Then the page should have no accessibility violations` | any violation |
  | `Then the page should have no accessibility violations of impact "critical" or higher` | violations at or above that impact |
  | `… no serious accessibility violations excluding "footer, .chat-widget"` | serious or critical, outside those elements |
  | `Then the "main" region should have no serious accessibility violations` | serious or critical, inside that element |
  | `Then the page should meet WCAG "2.2 AA"` | any violation of WCAG 2.0, 2.1 or 2.2 at level A or AA |

- **Security scans** (*Quality › Security scans*): an OWASP ZAP **baseline** scan of the project URL or an environment. ZAP crawls the site and applies its passive rules; nothing is attacked.
  - The crawler never POSTs forms. On read-only environments it submits no forms at all.
  - Extra start pages reach pages that links do not.
  - Each scan fails on a risk level you choose and keeps ZAP's HTML report.
  - Every alert shows where it was found and how to fix it, and becomes a defect in one click. Logging an alert that is already logged opens the existing defect.
- **API collections** (*Quality › API collections*): Postman collections run with **Newman** against the project URL or an environment (`{{baseUrl}}`).
  - Upload a collection, or generate one from the project's API test cases. A generated collection is rebuilt from the cases before each run.
  - Collections refer to secrets by name (`{{SHOP_API_KEY}}`). TestForge passes only the secrets a collection uses, deletes them after the run, and removes them from the stored output.
  - Each request shows its response and assertions. A failed request becomes a defect in one click.

### Releases, test cycles and test data

- **Releases & cycles** (*Quality › Releases & cycles*): a release (for example `2.4.0`) groups test cycles. A cycle has:
  - a scope of test cases, an owner and an assignee per case (assignees are notified);
  - an environment and start / due dates;
  - results: from the run it starts (*Run automated*), from a finished run you attach (a CI run, for example), and from manual entries. The newest result per case wins;
  - exit criteria: minimum pass rate, every case executed, no blocked cases, and limits on open critical / major defects linked to the cases.
- **Sign-off** (admins) records approve or reject with a comment and a snapshot of the evidence: counts, criteria, every result, the runs and the linked defects. Approving with unmet criteria needs an explicit waiver and a reason. A signed-off cycle is locked until an admin reopens it; the history keeps every decision.
- **Test data** (*Infrastructure › Test data*): named data sets with rows per environment (an environment without rows of its own uses the *Any environment* rows). Secret columns are encrypted and never shown again. A run gets its environment's rows in a temporary file that is deleted when the run ends.

  | Step | Loads into the scenario's variables |
  |---|---|
  | `Given I use the test data "users"` | the first row |
  | `Given I use row 2 of the test data "users"` | that row |
  | `Given I use the test data "users" where "role" is "admin"` | the first matching row |

  Later steps use the columns as `<username>`, `<password>`.

### Notifications

The bell shows each user their own notices; *Settings › Notifications* chooses, per event, whether it appears in the bell and whether it is also emailed.

| Event | Who |
|---|---|
| A run finished | whoever started it (not scheduled or agent runs) |
| A QA agent failed | whoever started it and the agent's owner |
| A defect, story or test cycle case was assigned | the assignee |
| A cycle was signed off or rejected | its owner, its assignees and whoever created it or its release |
| A performance test, security scan or API collection run failed | whoever started it |
| Devices and system events | admins |

Nobody is notified about their own action, and a notice about a project only reaches people who can open it. Email uses the **Email (SMTP)** settings (admins, same page; password in the secret `SMTP_PASSWORD`); each recipient gets their own message, with links built from `TF_PUBLIC_URL`.

## Admin console (port 4001)

- **Overview:**
  - Totals across all projects, with pass rate, open and critical defects, and story coverage.
  - A runs-per-day trend.
  - Each project's health.
  - What each person is working on: open stories, runs, cases written, bugs logged and last activity.
- **Projects:** cases, automation, approvals, execution, runs, pass rate, defects, stories and agents for each project.
- **Team & access:**
  - Add people and choose their role and projects.
  - Store their Jira account id and GitHub login.
  - Disable or remove them.
  - Each person has a drawer with their stories, runs and recent actions.
- **Assignments:**
  - Give stories to QA engineers with a due date.
  - With "Also assign on the board", the Jira assignee or GitHub assignee is updated, and a comment is added.
  - Assigned stories show up in the person's **My tasks**.
- **Single sign-on:** see *Single sign-on* below.
- **Audit log:** filter by person, path or status.

### Single sign-on

People can sign in with **Google**, **Microsoft Entra ID**, **Okta** or any other **OpenID Connect** provider (Keycloak, Auth0, Authentik…). Add a provider under **Admin console › Single sign-on**, then register the redirect URI the page shows with the provider:

```
<TF_PUBLIC_URL>/api/auth/sso/<provider id>/callback
```

Set `TF_PUBLIC_URL` to the exact address people open in their browser, or the provider rejects the redirect. Without it, the address of the request is used.

| Provider | What to enter |
|---|---|
| Google | OAuth client id and secret (Google Cloud › Credentials › *Web application*). Add your Workspace domain under **Allowed email domains** so only your organization can sign in; with one domain, Google's account chooser is limited to it, and the token's `hd` claim is checked. |
| Microsoft Entra ID | **Directory (tenant) id**, a GUID: `common`/`organizations` are refused, so only your tenant can sign in. Entra does not mark emails as verified, so turn on *Trust the email Entra sends* (only for a single-tenant app whose users cannot change their own email); the `email` claim is used, or `preferred_username` without it. For group rules, emit the `groups` claim (it carries group object ids). |
| Okta | Okta domain (`acme.okta.com`) and, for a custom authorization server, its id (`default`). For group rules, add a `groups` claim and the `groups` scope. |
| Other OpenID Connect | The issuer URL (`https://…`; discovery at `/.well-known/openid-configuration`). |

- **Who can sign in:** a verified email is required (`email_verified`; for Entra, *Trust the email Entra sends*), and it must be in **Allowed email domains** when that is set.
- **Accounts:**
  - An identity is linked to a TestForge account the first time it is used: by its email if an account has it, otherwise a new account is created (if *Create accounts on first sign-in* is on).
  - Later sign-ins match by the provider's subject id, so a changed email still finds the same account.
  - Disabled accounts cannot sign in. Accounts created by SSO have no usable password.
- **When someone leaves:** TestForge cannot see the provider's directory, so it asks the provider again regularly.
  - A sign-in through a provider lasts **12 hours** by default (*Sign-in lasts*, 1–168 h). Password sessions still last up to 7 days.
  - Personal API tokens of people who must use SSO **pause after 30 days** without an SSO sign-in (*Pause API tokens after*, 0 = never). The person sees why on *My account*; one SSO sign-in resumes them.
  - This covers people without a password, and everyone except admins when password sign-in is limited to admins. People who may still sign in with a password keep their tokens, because the password is their proof.
  - To lock someone out at once, disable them in **Team & access**: this ends their sessions and stops their tokens.
- **Roles:**
  - Rules are written one per line: `claim=value -> role`, e.g. `groups=qa-* -> runner` or `roles=TestForge.Admin -> admin`. `*` matches anything and the highest matching role wins.
  - Without a match, the account gets **Role when no rule matches**; *Not allowed in* refuses the sign-in.
  - With *Update the role at every sign-in*, the role follows the provider; otherwise it is set when the account is created and admins change it in **Team & access**.
- **Password sign-in:** choose *Only admins* to make everyone else use SSO, and keep the admin password as a way in if the provider is down. Service tokens (CI, MCP) are not affected.
- **Security:**
  - The flow uses the authorization code with PKCE (S256), `state` and `nonce`.
  - The ID token's signature is checked against the provider's keys, along with its issuer, audience and expiry.
  - The sign-in must finish in the browser that started it, within 10 minutes.
  - Client secrets are stored encrypted.

## Integrations

These live under *Settings* (admin). Tokens are encrypted secrets and are never sent back to the browser.

| Integration | Settings | Secret |
|---|---|---|
| Jira (Cloud or Data Center) | URL, default project, account email, story / bug issue types, sprint and acceptance-criteria fields | `JIRA_API_TOKEN` |
| GitHub Issues | repository, epic / story labels, key prefix, bug labels | `GITHUB_ISSUES_TOKEN` (falls back to `GITHUB_TOKEN`) |
| GitHub (pull requests) | repository, base branch, projects folder | `GITHUB_TOKEN` |
| Project board | each project picks Jira or GitHub Issues and its own project key / repo | — |
| Google Chat / Microsoft Teams | events, digests | `GOOGLE_CHAT_WEBHOOK_URL`, `TEAMS_WEBHOOK_URL` |
| Email (SMTP) | host, port, security (STARTTLS / TLS / none), username, From | `SMTP_PASSWORD` |
| BrowserStack | — | `BROWSERSTACK_USERNAME`, `BROWSERSTACK_ACCESS_KEY` |
| AI providers | enable, model, endpoint, default | `ANTHROPIC_API_KEY`, `GITHUB_MODELS_TOKEN`, `GEMINI_API_KEY`, `XAI_API_KEY`, `OPENAI_API_KEY`, `AZURE_OPENAI_API_KEY`, `MISTRAL_API_KEY`, `OPENROUTER_API_KEY` (Ollama needs none) |

AI accounts are API keys. Consumer chat subscriptions cannot be linked to an API.

Endpoints are restricted to the providers' hosts:
- Azure OpenAI uses `*.openai.azure.com`.
- Ollama may use plain http, but only on loopback.
- Add other hosts with `TF_AI_EXTRA_HOSTS`.

Imports page through every result: up to 2,000 issues per board.

### Connection checks

**Test connection** (on the Jira, GitHub Issues, GitHub repository and BrowserStack cards, and next to the email settings) signs in with the saved settings and reads what TestForge needs. It shows each step as passed, warning or failed, with the reason. It never creates or changes anything.

| Integration | What is checked |
|---|---|
| Jira | sign-in (shows the account), the project, the story and bug issue types, permissions (browse, create, comment, transition, assign), the sprint and acceptance-criteria fields |
| GitHub Issues | the repository (issues on, write access) and the epic and story labels |
| GitHub repository | push access, the base branch (and whether it is protected), the projects folder |
| Email (SMTP) | connects and signs in (TLS / STARTTLS / plain) without sending |
| BrowserStack | the App Automate plan and parallel sessions in use |
| Single sign-on | the provider's discovery document and PKCE support |
| Server | storage (JSON files or PostgreSQL, with write errors) and the k6, Java, JMeter and ZAP installs |

**Admin console › Connection checks** lists every check, with **Run all checks** for the read-only ones. Chat webhooks, Slack and AI providers only have a **Send test** button that asks first, because testing them posts a message or makes a request.

The read-only checks also run every `TF_SELFTEST_HOURS` hours (default 6; `0` turns this off). Admins get a notification when a check starts failing and when it passes again, not on every run.

## Exports

*Settings › Exports & API collection*:
- **Test cases:** Excel, CSV, Markdown, JSON or `.feature` files.
- **Test scripts:**
  - Playwright + Cucumber (TypeScript)
  - Selenium + Cucumber-JVM + TestNG (Java)
  - Selenium (TypeScript)
  - Cypress + Cucumber
  - WebdriverIO + Cucumber
  - Appium + WebdriverIO (TypeScript) or Appium java-client + Cucumber-JVM (Java)
- **API collections:**
  - a Postman v2.1 collection of the project's API test cases;
  - TestForge's own REST API as **OpenAPI 3.1** (`GET /api/openapi.json`) or a **Postman collection** (`GET /api/openapi/postman.json`).

  Both TestForge descriptions are generated from the live routers. Each operation states the role it needs.

### Export builds in CI

`.github/workflows/exports-build.yml` builds every script export the way a team would after downloading it. It runs on changes to the templates or the step library, and weekly, because the exports use version ranges.
- **Java** (Selenium, Appium): `mvn test-compile`, then a Cucumber dry run.
- **TypeScript:** `npm install` and `tsc --noEmit`. Playwright also runs `bddgen`, and Selenium TS runs a cucumber-js dry run.

The dry runs fail if a step in the sample features has no step definition. No browser or device is started.

Run it locally with `npm run exports:build -w server -- [--targets selenium-java,cypress] [--out <dir>] [--write-only]`. Java needs a JDK 17+ and Maven (or `MAVEN_CMD`).

## CI / CD

A pipeline can run TestForge on each commit and fail the build when the tests or quality gates fail. *Settings › CI / CD* gives a ready snippet for GitHub Actions, GitLab CI, Jenkins, Azure DevOps or plain `curl`, and lists recent pipeline runs.

- **Client:** `scripts/testforge-ci.mjs` has no dependencies and needs Node 18+. It reads `TESTFORGE_URL`, `TESTFORGE_TOKEN` (a QA engineer's personal API token), `TESTFORGE_PROJECT` and optionally `TESTFORGE_AGENT`. It detects the CI system, starts the run, waits, and writes a JUnit report with `--junit <file>`. Exit codes: `0` passed, `1` failed, `2` error or timeout.
- **What runs:** a QA agent (`--agent <name or id>`, with its preflight and quality gates) or a plain run (`--types`, `--cases`, `--browsers`, `--env`).
- **GitHub:** `.github/workflows/testforge-gate.yml` runs on pull requests once the repository variable `TESTFORGE_PROJECT` is set (secrets `TESTFORGE_URL`, `TESTFORGE_TOKEN`; variable `TESTFORGE_AGENT` is optional). When the `GITHUB_TOKEN` secret is set in TestForge, TestForge also sets a `TestForge / <project>` commit status (pending, then success or failure) and comments the result on the PR. Use `--no-status` to turn this off.
- **API:** `POST /api/projects/:pid/ci/runs`, `GET /api/projects/:pid/ci/runs[/:id]` and `GET /api/projects/:pid/ci/runs/:id/junit.xml`.

## MCP server (VS Code, Cursor, Claude Code…)

Editor configs ship in `.vscode/mcp.json`, `.cursor/mcp.json` and `.mcp.json`. To connect:

1. Create a personal API token under *Settings › My account & API tokens*.
2. Set `TESTFORGE_URL` (default `http://localhost:4000`) and `TESTFORGE_TOKEN=tfp_…`.

The editor's AI then acts with your role. There is no push tool; code reaches GitHub only through pull requests.

## Docker

```bash
cp .env.example .env    # set TF_SECRET_KEY and TF_API_TOKEN
docker compose up --build
```

- **Ports:** 4000 (workspace), 4001 (Admin console) and 4100 (demo app).
- **First run:** create the admin from the browser, using `TF_API_TOKEN` as the setup token.
- **Volumes:** data, signed-in sessions, project features and visual baselines persist in volumes.
- **PostgreSQL:** `docker compose --profile postgres up --build` adds a database. Set `POSTGRES_PASSWORD` and `TF_DATABASE_URL=postgres://testforge:<password>@postgres:5432/testforge` in `.env`.

## Storage

TestForge keeps its records (users, projects, test cases, defects, releases, settings…) as JSON documents in `TF_DATA_DIR` by default. Set `TF_DATABASE_URL` to keep them in **PostgreSQL** instead (one row per document in `tf_documents`, `data jsonb`):

- **First start:** the documents already in `TF_DATA_DIR` are imported once. After that the database is the source of truth and those files are no longer read.
- **Reads and writes:** documents are loaded at startup and served from memory. Changes are written behind in order, retried while the database is unreachable, and flushed on shutdown. The Admin console shows the backend and any write errors; `/api/health` reports `degraded` while writes fail. Run one TestForge node per database.
- **Still on disk** in `TF_DATA_DIR` (keep it on a volume): run records and artifacts, reports, uploaded test plans, sessions and the audit log. The quarantine list is also mirrored to a file for the test runner.
- **Tools:**

  ```bash
  npm run db -w server -- status              # documents in the database, when JSON was imported
  npm run db -w server -- migrate [--force]   # import TF_DATA_DIR's JSON again (--force overwrites rows)
  npm run db -w server -- export ./backup     # every document as a JSON file: a backup, or the way back to file storage
  ```

  Stop TestForge before `migrate --force` or `export`.

## Environment variables

`.env.example` documents every variable. The main ones:

| Variable | Meaning |
|---|---|
| `PORT`, `TF_ADMIN_PORT` | Workspace port (4000) and Admin console port (4001; `0` turns the console off). |
| `TF_HOST`, `TF_ALLOWED_HOSTS` | Listen address and the Host header allow-list. |
| `TF_SECRET_KEY` | Encryption key for secrets and environment credentials. **Required in production.** |
| `TF_API_TOKEN`, `TF_RUNNER_TOKEN`, `TF_VIEWER_TOKEN`, `TF_ACCESS_TOKENS` | Service tokens. `TF_API_TOKEN` also claims the first admin remotely. |
| `TF_AUTH=off` | Single-user local mode with no accounts (development only). |
| `TF_PUBLIC_URL` | Public address, used in links in emails, chat, Slack and tracker comments, and in single sign-on redirect URIs (must match the browser address). |
| `TF_DATA_DIR` | Where users, runs, cases, defects and settings are stored (`server/data`). |
| `TF_SELFTEST_HOURS` | How often the read-only connection checks run (default 6, `0` = never). |
| `TF_DATABASE_URL` | `postgres://…` keeps records in PostgreSQL instead of JSON files (see *Storage*). |
| `TF_MAX_CONCURRENT_RUNS`, `TF_RUN_RETENTION_*`, `TF_ARTIFACT_RETENTION_DAYS` | Capacity and retention. |
| `TF_AI_EXTRA_HOSTS`, `TF_TRACKER_EXTRA_HOSTS` | Extra allowed hosts for AI endpoints and Jira Data Center. |
| `TF_K6_PATH`, `TF_JAVA_PATH`, `TF_JMETER_HOME`, `TF_ZAP_HOME` | Where k6, Java, JMeter and ZAP are, when they are not on the `PATH` (the Docker image sets them up). `TF_ZAP_HEAP` sets ZAP's Java heap (`1g`). |
| `TESTFORGE_URL`, `TESTFORGE_TOKEN` | MCP server → control plane. |

## Tests

```bash
npm run test:server     # control-plane unit and API tests (node:test)
npm run typecheck       # all workspaces
npm run exports:build -w server   # build every script export (see *Export builds in CI*)
TF_E2E_PASSWORD=… npm run test:e2e   # Playwright end-to-end tests of TestForge itself (server must be running)
npm test                # the sample framework's own suites against the demo app
```

## Layout

```
frontend/          index.html (workspace) · admin.html (Admin console) · js/ (ES modules, no build step) · css/
server/src/        index.ts (both listeners, access control) · api/ (project-scoped routers) · services/ · lib/
framework/         playwright.bdd.config.ts · bdd/ (shared step library) · projects/<id>/features|steps · tests/ (explorer, legacy suites)
mcp/               MCP server (stdio)
demo-app/          sample shop + workplace app with seeded defects
e2e/               end-to-end tests of TestForge
docs/design.md     design system (tokens, components, layout rules)
```
