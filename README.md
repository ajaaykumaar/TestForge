# TestForge QA: a Playwright control plane you run from the browser

TestForge is a Playwright + TypeScript test framework with a browser control plane. The UI is the Google Stitch "TestForge QA Control Plane" design. In the UI you pick a target URL, test types and browsers, then click **Run**. You watch every step live, open the trace, approve visual baselines and manage environments, logins and secrets. Day-to-day runs need no CLI.

You can write test cases by hand or with any AI tool: ChatGPT/Claude in a browser, Copilot/Cursor/Claude Code through the bundled **MCP server**, or straight from the UI with a configured provider (Claude, GitHub Copilot, Gemini, Grok). Every spec is validated, run, and delivered to GitHub through a **pull request only**. The base branch never receives a direct push.

Beyond running specs, TestForge also covers:
- **Exploratory testing** with bugs filed to Jira or GitHub Issues;
- **story import** from Jira or GitHub Issues;
- **Google Chat / Microsoft Teams** notices and daily, weekly and monthly digests;
- a **Device Lab** for mobile web on 200+ device profiles, and native Android/iOS apps through **Appium** or BrowserStack;
- **cross-browser** runs on Chromium, Firefox, WebKit, Google Chrome and Microsoft Edge;
- an enterprise demo app, **Acme Workplace**, to practise on.

```
 Browser (Stitch UI) ──REST/WS──▶  server/  (Express + WebSocket orchestrator)
                                     │  spawns `playwright test` per run, streams NDJSON events,
                                     │  serves HTML report / traces / screenshots / baselines
 Editor AI ──MCP (stdio)──▶ mcp/ ────┤
                                     ▼
                                  framework/  (Playwright: POM, fixtures, 9 test types)
                                     │
                                     ▼
                          target app (your app, or demo-app/ on :4100)
 GitHub ◀── PR only (branch per sprint/epic/story) ── server/services/github.ts
   └─ Actions: PR gate · nightly matrix · visual baselines (PR) · direct-push guard · GHCR image
```

## Quick start

Prerequisite: Node ≥ 20.

```bash
npm run setup          # npm install + Playwright browsers (chromium, firefox, webkit)
cp .env.example .env   # set TF_SECRET_KEY to a long random string
npm run demo           # terminal 1: bundled target app → http://localhost:4100
npm start              # terminal 2: control plane       → http://localhost:4000
```

Open **http://localhost:4000** and go to **Test Matrix**. Tick test types and browsers, then click **Run Selected Tests**. The Live Execution view opens on its own.

The seeded **Local Demo** environment already has its credentials stored encrypted. Every sample spec passes against it out of the box.

Docker alternative: `TF_SECRET_KEY=... TF_API_TOKEN=... docker compose up --build` serves the UI on :4000 and the demo app on :4100.

## Access control

The control plane can start browsers against any URL, decrypt stored credentials into test processes, and open GitHub PRs, so it is locked down by default.

| Layer | Default | Setting |
|---|---|---|
| Network interface | Listens on `127.0.0.1` only. | `TF_HOST=0.0.0.0` for shared or Docker use. Always combine with a token. |
| Host allow-list | Only `localhost`, `127.0.0.1` and `[::1]` are accepted. This blocks DNS rebinding. | `TF_ALLOWED_HOSTS=testforge.acme.internal` |
| Same-origin writes | Cross-site POST, PUT and DELETE requests and WebSocket handshakes are rejected. This stops another website open in your browser from driving the API. | always on |
| Access tokens and roles | Off (single-user local mode: you are admin). | See below. |

### Roles: viewer, runner, admin

With no tokens configured, TestForge runs in **local single-user mode** and you are admin. This is the default for one person on their own machine. Roles apply as soon as any token is set.

Each role includes everything the role before it can do.

| Role | For | Can do |
|---|---|---|
| **viewer** | PMs, developers, stakeholders | Read dashboards, runs, the live view, reports, traces, screenshots, the test catalog, spec source, environments (credentials masked) and work items. Copy the AI prompt. |
| **runner** | QA engineers, CI pipelines | Everything a viewer can do, plus: start and abort runs; flag tests; refresh auth and probe environments; import and validate AI specs; run stories/epics/sprints; create, schedule and run **QA agents**; create story branches and **raise PRs**. |
| **admin** | QA leads, platform owners | Everything a runner can do, plus: add, edit and delete environments; secrets; integrations (GitHub, Slack, schedules); **approve visual baselines**; quarantine; delete specs; the audit log. |

Why the boundaries sit where they do:
- **Runners can raise PRs** because a PR is only a proposal: it still needs review and passing checks on GitHub before anything merges.
- **Approving baselines and quarantining tests are admin-only** because both change what counts as a pass, with no review step after them.
- **Secrets are hidden from runners and viewers entirely.** Not even the masked list is shown.

The permission map is one table in `server/src/lib/security.ts`. Any endpoint not listed there is admin-only (deny by default), so a new feature is never accidentally open to viewers.

#### Setting up a team

1. Generate one token per person or pipeline (at least 12 characters, each unique):
   ```bash
   node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
   ```
2. Put the tokens in `.env`. Named users are recommended, because their names appear in the audit log, on runs and on PRs:
   ```bash
   TF_ACCESS_TOKENS=alice:admin:<token>,bob:runner:<token>,ci:runner:<token>,pm:viewer:<token>
   ```
   For a single shared token per role, use these instead (or as well):
   ```bash
   TF_API_TOKEN=<token>      # admin
   TF_RUNNER_TOKEN=<token>   # runner
   TF_VIEWER_TOKEN=<token>   # viewer
   ```
3. Restart the control plane. The startup log confirms the setup, for example `tokens required (1 admin, 2 runner, 1 viewer)`. It warns if no admin token exists, because nobody could then change settings.
4. Give each person their token. They paste it into the sign-in prompt once.

The server refuses to start if a token is shorter than 12 characters, is reused, or if a `TF_ACCESS_TOKENS` entry isn't `name:viewer|runner|admin:token`.

#### Changing a role or revoking access

Edit the token list and restart:
- **Change a role:** keep the token and change the role. The person's next request uses the new role.
- **Revoke access:** remove the entry, or change the token. Existing browser sessions stop working immediately, because the session cookie is derived from the token.

#### Using a token
- **Browser UI:** asks for a token once and keeps an HttpOnly, SameSite=Strict session cookie for 7 days. The cookie holds an HMAC of the token, not the token itself. The header shows your role and name with **Sign out**.
- **What your role can't do:** controls are greyed out with a "Requires the runner/admin role" tooltip.
- **Server enforcement:** the server checks every request. A denied request gets 403 with a message naming the role it needs.
- **MCP:** reads the token from `TESTFORGE_TOKEN` (the editor configs pass `${env:TESTFORGE_TOKEN}` through), so the AI in your editor gets that token's role.
- **REST and CI clients:** send `Authorization: Bearer <token>`.
- **Always public:** the screens themselves (to show the prompt), `/api/health`, and `/api/hooks/trigger` (which has its own `TF_TRIGGER_TOKEN`).
- **Sign-in rate limit:** 10 failed attempts per IP per 10 minutes.

#### Accountability
- Runs record who started them (`actor` in run status: a user name, `scheduler` or `ci-webhook`).
- PR bodies and Slack messages say who raised the PR.
- Every state change, every denied request and every sign-in is appended to `server/data/audit.log`. Admins can read it with `GET /api/audit?limit=200&actor=bob`.

`docker compose` requires `TF_API_TOKEN` (admin), and passes through `TF_RUNNER_TOKEN`, `TF_VIEWER_TOKEN` and `TF_ACCESS_TOKENS`.

## Run retention

Screenshots, videos, traces and HTML reports are deleted after `TF_ARTIFACT_RETENTION_DAYS` (default 14). The run's `run.json` stays, so history, trends and flakiness scores still work.

Whole runs are deleted after `TF_RUN_RETENTION_DAYS` (90) or beyond `TF_RUN_RETENTION_MAX` (500). The newest `TF_RUN_RETENTION_KEEP` (20) runs and anything queued or running are never touched. Pruning runs at startup and every 6 hours.

## Screens

| Screen | URL | What it is wired to |
|---|---|---|
| Dashboard | `/dashboard/Dashboard.html` | `/api/stats`: KPIs, 14-day trend, workers, recent runs. Updates live. |
| Test Matrix | `/test-matrix-runner/TestMatrixRunner.html` | `/api/catalog`, `/api/environments`, `POST /api/runs/start`; QA Agents, **Exploratory testing** and **Device Lab** sections |
| Test Cases & Suites | `/test-cases-suites/TestCasesSuites.html` | Catalog tree, steps, Run Spec, **Import AI spec**, **Copy AI prompt**, **Story branch**, **Raise PR** |
| Live Execution | `/live-execution-trace/LiveExecutionTrace.html?run=<id>` | WebSocket `/ws`: steps, screencast, console/network logs, failure screenshots, trace viewer, Abort |
| Reports & Coverage | `/reports-coverage/ReportsCoverage.html?run=<id>` | `/api/runs/:id/report`: failures, flaky (quarantine), coverage, visual diff and **Approve Baseline**, Web Vitals, axe violations, **Retest failures**, **Bugs found** |
| Environments & CI | `/environments-ci-config/EnvironmentsCIConfig.html` | Environments CRUD, **Refresh Auth** (storageState), probe, secrets vault, integrations (GitHub, AI providers, Jira, GitHub Issues, Slack, Google Chat, Teams, schedule, webhooks) |

Admins also see a notification bell in the header (new devices and targets).

The Stitch HTML in `frontend/stitch/` is served exactly as designed. The server only removes the static demo `<script>` blocks and injects one bridge module from `frontend/app/`.

The design adds the following, all built from existing design tokens and components:
- a *Security* checkbox in the matrix;
- header buttons on Test Cases (Import AI spec, Copy AI prompt, Story branch, Raise PR);
- modals;
- an "Add environment" card.

## Folder tree

```
.
├── frontend/
│   ├── stitch/<screen>/<Screen>.html   # untouched Stitch screens
│   └── app/                            # bridge modules: core, runner, live, dashboard, reports, environments, cases, explore, trackers, devices, testplans
├── server/src/
│   ├── index.ts                        # static screens + /api + /ws + /artifacts + /baselines + /trace-viewer
│   ├── routes.ts                       # REST API (below)
│   ├── config.ts
│   ├── lib/        json-store · crypto (AES-256-GCM) · hub (WebSocket) · proc (spawn/kill tree) · ai-providers · trackers · chat · devices · doc-extract · requirements
│   ├── services/   runs · catalog · generated · github · workitems · settings · analysis · scheduler · agents · ai · findings
│   │               trackers · bugs · chat · notifications · devices · appium · testplans
│   └── cli/validate-generated.ts       # CI guardrail gate (same rules as the UI)
├── framework/
│   ├── playwright.config.ts            # setup, api, chromium, firefox, webkit, chrome, edge, mobile-chrome, mobile-safari, device-*, app-*
│   ├── config/env.ts                   # the only place that reads process.env
│   ├── pages/        BasePage, LoginPage, HomePage, CatalogPage, ProductPage, CartPage, CheckoutPage, OrdersPage, PageManager
│   ├── components/   BaseComponent, HeaderNav, ProductCard, DataTable
│   ├── api/          ApiClient (REST), GraphQLClient, zod schemas
│   ├── fixtures/     pages · auth (actor per role) · api · network (mock 500/latency/offline) · observability · index
│   ├── utils/        factories · flaky-classifier · a11y · perf · security · tf-channel
│   │   └── reporters/  stream-reporter (NDJSON → UI) · summary-reporter (JSON + webhook + email)
│   ├── tests/
│   │   ├── setup/auth.setup.ts         # storageState per role and environment
│   │   ├── smoke/ sanity/ e2e/ regression/ api/ visual/ a11y/ perf/ cross-browser/ security/
│   │   ├── integration/ health/ explore/ mobile-app/
│   │   └── generated/<STORY-KEY>/*.spec.ts   # AI-generated specs (validated on save)
│   └── baselines/<project>/…           # committed visual baselines (per OS)
├── mcp/src/index.ts                    # MCP server for code editors
├── demo-app/                           # sample targets: Acme Shop (REST + GraphQL) and Acme Workplace (src/workplace/)
├── docs/AI_TEST_AUTHORING.md           # the contract every AI-written spec follows
├── scripts/setup-branch-protection.mjs
├── .github/  workflows/ · actions/setup · CODEOWNERS · pull_request_template.md
├── .vscode/mcp.json  .cursor/mcp.json  .mcp.json
├── Dockerfile  docker-compose.yml  .env.example
```

## Test types

| Tag | Spec | What it covers |
|---|---|---|
| `@smoke` `@sanity` | `smoke/app-health`, `sanity/core-navigation` | Routes respond, no console errors, core navigation. |
| `@e2e` | `e2e/checkout-multi-role` | A customer and an admin, each in their own authenticated context, in one test. |
| `@regression` | `regression/cart-promo` | Data-driven promo rules. Sharded in CI; flaky classification by the reporter. |
| `@api` | `api/catalog-contract.api`, `api/network-mocking` | REST + GraphQL with zod contracts; `page.route` mocking of 500s, latency and offline. |
| `@visual` | `visual/home.visual` | Screenshots with masks. **Approve Baseline** in the UI calls `/api/baselines/update`. |
| `@a11y` | `a11y/wcag.a11y` | axe WCAG 2.1 AA, with structured violations shown in Reports. |
| `@perf` | `perf/web-vitals.perf` | LCP, CLS, INP, TTFB and navigation timing against budgets (`TF_PERF_*`). Enforced on Chromium. |
| `@crossbrowser` | `cross-browser/responsive`, `cross-browser/engine-compat` | Desktop and mobile viewports; per-engine checks (no console errors, images and fonts load, state survives reload, keyboard, native validation, 200% text). Runs on all 5 desktop browsers and both mobile projects. |
| `@security` | `security/browser-security` | Cookie flags, CSP/headers, reflected and stored XSS payloads. |
| `@integration` | `integration/ui-api-consistency`, `api/workplace.api` | The UI and the API agree; workplace workflows, state machine, locking, idempotency, rate limits. |
| `@health` | `health/daily-health` | Read-only page checks for production (used by the *Prod Daily Health* agent). |
| `@explore` | `explore/explore` | Seeded exploratory crawl (see *Exploratory testing*). Runs only when started from the Explore panel. |
| `@mobile-app` | `mobile-app/app-health` | Native app launch, foreground/background, rotation and relaunch through Appium. Runs only in `app-*` projects. |
| `@destructive` | any | Automatically excluded when the environment is marked read-only. |

Locators live in page objects and components only, specs call actions, and there is no `waitForTimeout` anywhere.

## QA agents: preselected checks, on demand or on a schedule

A **QA agent** is a saved bundle of checks that runs a whole QA pass with nobody at the keyboard. It is deterministic: Playwright runs the checks and TestForge applies the rules. No AI model is involved. Agents live on **Test Matrix & Runner**, in the **QA Agents** section below the run controls.

Each agent preselects:

| What | Options |
|---|---|
| Suites | smoke, sanity, E2E, regression, API, visual, WCAG, Core Web Vitals, cross-browser, security |
| Browsers | Chromium, Firefox, WebKit, Google Chrome, Microsoft Edge, Mobile Chrome, Mobile Safari (none needed for API-only agents) |
| Test-case scope (optional) | Spec folders or files under `tests/`, with an optional `:line`, and/or a tag filter such as `@story-CHK-101`. Use it to schedule specific test cases. |
| Pipeline checks | see the table below |
| Quality gates | minimum pass rate, maximum failures, maximum flaky tests, maximum minutes |
| Schedule | 5-field cron in any IANA time zone, for example `0 2 * * *` in `Asia/Kolkata` |

On every execution the agent runs the checks you picked, in this order:

| Step | What it does |
|---|---|
| **Preflight** | Probes the environment URL. If it is unreachable or answers 5xx, the agent stops before testing. |
| **Fresh auth** | Re-creates the signed-in sessions (the `setup` project with `TF_FORCE_AUTH`). If sign-in fails, the agent stops. |
| **Test suites** | Always runs: the selected suites, browsers and scope, as one normal run with a live trace and a report. |
| **Triage failures** | Re-runs each failed test once, isolated and without retries (up to 50 tests). A test that now passes counts as flaky; one that fails again is a confirmed failure. |
| **Quality gates** | Gives the verdict: pass rate, failures (confirmed failures when triage ran), flaky count and duration. Without gates, the agent passes when nothing failed. |
| **Notify** | Posts the verdict and every step to Slack (secret `SLACK_WEBHOOK_URL`). It is skipped if the secret is missing and never changes the verdict. |

**Creating an agent.** There are three ways:
- start from a template: Release Readiness, Cross-Browser Matrix, PR Fast Gate, Nightly Regression, Accessibility & Visual Guard, Security Sweep, Prod Daily Health or Smoke Monitor;
- choose **New agent**;
- set up the matrix as usual and choose **Save as QA Agent**.

**Running an agent.** Each agent has these actions:
- **Run now** and **Abort**;
- **Schedule** / **Pause schedule**;
- **Edit** and **Delete**;
- **History**, which shows past verdicts, each step's detail, and links to runs and reports.

Each step's run opens in Live Execution, and the runs show up in Reports like any other run.

**Scheduling rules:**
- A schedule may fire at most every 5 minutes.
- If the previous execution is still running, the tick is skipped.
- Scheduled executions are recorded with actor `scheduler`. Manual ones record the signed-in user.
- Agents are stored in `server/data/agents.json` and executions in `server/data/agent-executions.json` (the last 300).
- An execution cut short by a restart is marked as an error.

**Who can do what.** Viewers can see agents and their history. **Runners** can create, edit, schedule, run, abort and delete agents. Agents start no runs that need admin rights: there are no baseline updates and no quarantine changes.

## AI-generated test cases

**From any AI tool, using the browser:**
1. On **Test Cases**, click **Copy AI prompt**. The prompt contains the contract, the available page objects and fixtures, and your acceptance criteria.
2. Paste it into the AI tool of your choice.
3. Paste the answer back with **Import AI spec**. Pick the story key and file name; you can also upload a `.ts` file.

When you save, the server:
1. strips markdown fences and fixes import depth;
2. applies the guardrails: framework fixtures only, no hard waits, a type tag present, no `test.only`, and so on;
3. runs `tsc`;
4. runs `playwright --list`.

If any check fails, **nothing is saved** and you see each issue with its line number. If all checks pass, the spec appears in the tree and can run straight away.

**From your editor through MCP:** see the next section. The AI can save a spec, read the rejection, fix it and save again by itself.

**From the UI with a built-in provider:** an admin enables one or more providers under Environments & CI → Integrations and stores the key as a secret. The **Generate** dialog on Test Cases then writes the spec and runs it through the same checks before saving.

| Provider | Secret | Default model |
|---|---|---|
| Claude (Anthropic) | `ANTHROPIC_API_KEY` | `claude-opus-5-5` |
| GitHub Copilot (GitHub Models) | `GITHUB_MODELS_TOKEN` (falls back to `GITHUB_TOKEN`) | `openai/gpt-4.1` |
| Google Gemini | `GEMINI_API_KEY` | `gemini-2.5-pro` |
| xAI Grok | `XAI_API_KEY` | `grok-4` |

Endpoints must use HTTPS and be on an allow-list of the providers' own hosts. Add more hosts, for example a corporate gateway, with `TF_AI_EXTRA_HOSTS`. Keys are kept only in the encrypted secrets vault.

The AI providers only write tests and, if you choose AI-assisted mode, add to test plans. QA agents, triage and exploratory testing never call a model.

**Retest:** in Reports, **Retest failures** reruns a run's failed tests, or the ones you pick (up to 200). It reruns them on the same environment and projects with no retries, and the new run is labelled `Retest · <original>`. Use `POST /api/runs/:id/retest` or the MCP tool `testforge_retest_failures` for the same thing.

## Test plans and test cases from a PRD, FRD or BRD

On **Test Cases**, click **Test plan from PRD**. Upload the requirements document or paste its text, then click **Generate test plan**. This needs the runner role; viewers can open and download plans.

| Accepted | Not accepted (with the reason shown) |
|---|---|
| PDF with a text layer, Word `.docx`, Markdown, plain text, HTML; up to 20 MB | legacy `.doc` (save as `.docx`), macro files, spreadsheets, slides, scanned PDFs with no text (run OCR first), files whose content does not match the extension |

**What it produces**
- **Requirements**: ids such as `FR-1`, `BR-203` or `SEC-2`; "shall/must" statements; user stories; tables of requirements; Given/When/Then and acceptance criteria. Priority comes from the document or MoSCoW. It also reads out-of-scope items and assumptions. Revision history and glossaries are skipped.
- **Test cases**: each is linked to one requirement and has technique, preconditions, steps, test data, expected result and priority. Types are positive, negative, boundary, false-positive, security, role-based access, performance, accessibility, compatibility and resilience. Boundary cases come from the numbers in the text: ranges (min−1, min, mid, max, max+1), money thresholds ($1,000.00 vs $1,000.01), lockouts (N−1, N, reset, duration) and deadlines.
- **Review findings**: vague words ("fast", "intuitive"), non-functional requirements with no measurable target, stories without acceptance criteria, missing error behaviour, compound requirements, "should/may", duplicate ids, and documents with no requirements (shown as 0% coverage, never 100%).
- **Test plan**: the IEEE 829 / ISO 29119-3 sections: scope, approach, pass/fail, entry and exit criteria, suspension, environments, roles, an estimate, risks, deliverables and approvals. A traceability matrix links each requirement to its cases.

**Downloads**
- **Excel**: Summary, Test Plan, Requirements, Test Cases, Traceability and Review Findings sheets. The Test Cases sheet has Status (Not Run, Pass, Fail, Blocked, Skipped), Actual result, Defect ID, Tester and Executed on columns to fill in during execution. Traceability and summary counts are formulas, so they update as you fill in the statuses.
- **Markdown**: the plan for a wiki or pull request.
- **CSV**: test cases for import into TestRail, Xray or Zephyr. Cells that could run as spreadsheet formulas are neutralised.

From a requirement, **Generate Playwright spec** opens the Generate dialog prefilled with the requirement and its cases. If no AI provider is set up, it opens **Copy AI prompt** prefilled instead.

**Analysis modes**
- **Rules-based** (the default) is deterministic and never leaves the server.
- **AI-assisted** appears once an admin enables an AI provider. It sends the document text to that provider and merges the extra requirements, cases and open questions after validating them. If the provider fails, the plan falls back to the rules-based result and says so.

**What is stored:** only the plan, the file name and the file's SHA-256, under `server/data/testplans/` (latest 300). The uploaded file is not stored.

## Exploratory testing

The **Exploratory testing** card on Test Matrix crawls the target app. You choose:
- the roles to explore as;
- the start paths;
- the page and action budget;
- a seed, so a session can be replayed exactly;
- optional input fuzzing and accessibility scans.

Destructive actions (delete, pay, sign out…) are skipped unless you allow them.

The crawler records:
- uncaught JavaScript errors and console errors;
- 5xx responses and failed requests;
- broken links (404/410 and other 4xx);
- error text shown on the page;
- broken images;
- WCAG violations;
- slow pages;
- executed XSS payloads (when fuzzing).

Findings are de-duplicated and get a severity.

In Reports, **Bugs found: N** lists the findings. **File bug** sends one to Jira or GitHub Issues with the steps, the evidence and a link back to the run. A finding is filed once per tracker; filing it again returns the existing issue.

## Jira and GitHub Issues: import epics and stories, file bugs

An admin sets up the trackers under Environments & CI → Integrations:

| Tracker | Settings | Secret |
|---|---|---|
| Jira (Cloud or Data Center) | site URL (`https://<site>.atlassian.net`; other hosts must be listed in `TF_TRACKER_EXTRA_HOSTS`), email (Cloud), project key, issue types, acceptance-criteria field, bug type | `JIRA_API_TOKEN` (Cloud API token, or a Data Center PAT) |
| GitHub Issues | `owner/repo`, epic label, story label, bug labels | `GITHUB_ISSUES_TOKEN` (falls back to `GITHUB_TOKEN`) with *Issues: read/write* |

To import, click **Import stories** on Test Cases, pick an epic, then tick the stories you want. TestForge fetches the stories from the tracker itself rather than trusting the browser, and adds them to Sprints → Epics → Stories with their description, acceptance criteria and sprint. It can also create each story's branch. The **Copy AI prompt** and **Generate** dialogs then prefill the story's details.

Only HTTPS is accepted, URLs with embedded credentials are refused and redirects are not followed.

## Google Chat and Microsoft Teams

Set up the **Google Chat** and **Microsoft Teams** rows under Environments & CI → Integrations:

| Channel | Secret | Accepted webhook |
|---|---|---|
| Google Chat | `GOOGLE_CHAT_WEBHOOK_URL` | `https://chat.googleapis.com/v1/spaces/…/messages?…` |
| Microsoft Teams | `TEAMS_WEBHOOK_URL` | a Teams *Workflows* webhook (`*.logic.azure.com`, `*.environment.api.powerplatform.com`) or a legacy `*.webhook.office.com` connector |

Each channel chooses which events it posts:

| Event | When |
|---|---|
| `pr` | A story PR is raised or updated. |
| `bug` | A finding is filed as a bug. |
| `run` | A run finishes (all runs, or failed runs only). |
| `digest` | Daily, weekly and/or monthly test-status digest at a chosen hour and time zone: runs, pass rate, failures, flaky tests, PRs and bugs for the period. |
| `device` | A new device profile or test target was found (see Device Lab). |

Messages are Google Chat cards or Teams Adaptive Cards with a link to the run. **Send test message** checks a channel, and `POST /api/chat/digest` sends a digest on demand. A chat outage never blocks a run or a PR.

## Device Lab: mobile web, native apps, Appium

The **Device Lab** on Test Matrix covers both mobile web and native apps.

### Mobile web on device profiles

Pick from 200 phones, tablets and foldables, iOS and Android, taken from Playwright's device descriptors. You can filter by platform, form factor, orientation or name, and quick picks are provided. Each selected device becomes a `device-<id>` project, using the device's viewport, scale factor, user agent and touch support on the matching engine.

### New devices

**Add new device** creates a custom profile, prefilled from a similar device.

At startup and every 6 hours, TestForge checks for:
- new Playwright device descriptors;
- new emulators, simulators or connected devices;
- new BrowserStack devices.

Admins get a notice in the bell for each one, and in Google Chat or Teams if `device` is enabled.

### Native Android and iOS apps

**Find devices** discovers native app targets from these sources:

| Source | What is listed |
|---|---|
| Android SDK | AVDs and devices from `adb` |
| macOS | iOS simulators (`simctl`) |
| Appium | any running server |
| BrowserStack App Automate | its real-device cloud (`BROWSERSTACK_USERNAME` / `BROWSERSTACK_ACCESS_KEY`) |

To run app tests:
1. Upload an `.apk`, `.aab`, `.ipa` or a zipped `.app`, or register an app that is already installed by its package/bundle id.
2. Pick targets and a suite.
3. Click **Run app tests**.

Specs in `tests/mobile-app/` use the WebdriverIO fixture `app`. On failure the fixture attaches a device screenshot and the UI hierarchy.

### Appium

Appium 4 ships with the framework workspace. From the **Appium** dialog you can:
- install the UiAutomator2 driver (XCUITest needs macOS);
- start and stop a managed server on `127.0.0.1:4723`;
- set the Android SDK path.

To use your own Appium server or BrowserStack instead, set the Appium URL in the Device Lab settings.

## Demo app: Acme Shop and Acme Workplace

`npm run demo` serves two apps on :4100:
- **Acme Shop** (`/`): catalog, cart, promo codes, checkout, orders, REST + GraphQL.
- **Acme Workplace** (`/workplace`, API under `/api/workplace`): an enterprise expenses-and-leave system. Its features are listed below.

**Acme Workplace features:**

| Area | Features |
|---|---|
| Users and roles | Employee, manager and finance (accounts below). Role-based navigation. |
| Expense claims | Multi-step claim wizard; multi-currency amounts with conversion; receipts required above $75; per-category limits. |
| Approvals | State machine: draft → submitted → approved/rejected → reimbursed. Four-eyes rule; a reason is required to reject; bulk approvals with partial (207) results. |
| Leave | Business-day calculation, balances, overlap detection. |
| Data | People directory, dashboard chart, sortable/filterable/paginated tables, CSV export protected against formula injection, async report jobs (202, then poll, then download). |
| Localisation | en, de, hi, ja. |
| API behaviours | Optimistic locking (`If-Match`: 428/412), `Idempotency-Key`, rate limiting per session (429 + `Retry-After`). |

| Account | Password | Workplace role |
|---|---|---|
| `customer@testforge.dev` | `Customer#2024` | employee |
| `manager@testforge.dev` (`TF_MANAGER_USER/PASS`) | `Manager#2024` | manager |
| `admin@testforge.dev` | `Admin#2024` | finance |

**Seeded bugs for exploratory practice:** start the demo with `DEMO_BUGS=1` (off by default) to turn on deliberate defects:
- a 500 error with a leaked stack trace on a search containing a quote;
- negative claim amounts accepted;
- reflected XSS in People search;
- a broken dashboard image;
- a console error on Reports;
- an unlabelled Status filter;
- a 3.5 s slower Approvals page.

The specs in `tests/e2e/workplace.spec.ts` and `tests/api/workplace.api.spec.ts` expect the defects to be off.

## MCP server (VS Code, Cursor, Claude Code, Windsurf…)

The control plane must be running (`npm start`). The repo already contains the editor configs:

| Editor | File | Notes |
|---|---|---|
| VS Code (Copilot Chat, agent mode) | `.vscode/mcp.json` | Click *Start* on the server, then enable it in the tools picker. |
| Cursor | `.cursor/mcp.json` | Settings → MCP shows **testforge**. |
| Claude Code | `.mcp.json` | Approve the project server on first launch. |
| Anything else | `node node_modules/tsx/dist/cli.mjs mcp/src/index.ts` | stdio. Env `TESTFORGE_URL` (default `http://localhost:4000`), optional `TESTFORGE_TOKEN`. |

The server provides 37 tools:

- **Authoring:** `testforge_get_authoring_guide`, `testforge_get_framework_context`, `testforge_list_tests`, `testforge_get_test_source`, `testforge_save_spec`, `testforge_validate_spec`, `testforge_list_generated`, `testforge_generate_with_provider`
- **Running:** `testforge_run_tests` (types, browsers, files or grep; waits and returns failures), `testforge_get_run`, `testforge_wait_for_run`, `testforge_get_test_details` (steps, errors, logs, trace link), `testforge_get_run_report`, `testforge_retest_failures`, `testforge_abort_run`, `testforge_update_baselines`, `testforge_quarantine_tests`
- **Exploratory and bugs:** `testforge_explore`, `testforge_get_findings`, `testforge_file_bug`, `testforge_qa_report`
- **Trackers:** `testforge_list_epics`, `testforge_import_stories`
- **Devices and apps:** `testforge_list_devices`, `testforge_run_on_devices`, `testforge_run_app`
- **QA agents:** `testforge_list_agents`, `testforge_save_agent` (create/update, schedule, start from a template), `testforge_run_agent` (waits for the verdict), `testforge_get_agent_execution`
- **Environments:** `testforge_list_environments`, `testforge_refresh_auth`
- **Delivery:** `testforge_list_work_items`, `testforge_create_story_branch`, `testforge_run_work_item`, `testforge_raise_pull_request`, `testforge_github_status`

The editor's AI has the role of the token in `TESTFORGE_TOKEN`:

| Tools | Role needed |
|---|---|
| All `get_` / `list_` / `wait_for_` tools, `testforge_github_status` | viewer |
| `testforge_save_agent`, `testforge_run_agent`, `testforge_save_spec`, `testforge_validate_spec`, `testforge_generate_with_provider`, `testforge_run_tests`, `testforge_retest_failures`, `testforge_explore`, `testforge_file_bug`, `testforge_import_stories`, `testforge_run_on_devices`, `testforge_run_app`, `testforge_run_work_item`, `testforge_abort_run`, `testforge_refresh_auth`, `testforge_create_story_branch`, `testforge_raise_pull_request` | runner |
| `testforge_update_baselines`, `testforge_quarantine_tests` (add/remove) | admin |

A **runner** token is usually right for authoring in the editor. With a lower role, a tool returns "Permission denied" naming the role it needs, and the AI can tell you.

There is no push tool. The prompt **`generate_tests_for_story`** runs the whole loop: it reads the contract, writes, saves, fixes, runs, reports, and then asks before branching or raising a PR.

## Sprints, epics, stories and GitHub (PR only)

An **admin** configures GitHub once (step 1). After that, **runners** create branches, write specs, run them and raise PRs (steps 2–4).

1. **Configure:** go to Environments & CI → Integrations → GitHub. Set the repo (`owner/name`), the base branch, and the spec root (`framework/tests/generated`). Add the secret **`GITHUB_TOKEN`**, a fine-grained token with *Contents: read/write* and *Pull requests: read/write* on that repo only. It is stored encrypted and never returned.
2. **Branch:** click **Story branch** (UI) or call `testforge_create_story_branch` (MCP). This creates `test/sprint-<n>/<EPIC>/<STORY>-<slug>` from the base branch. Each sprint, epic and story gets its own branch, so you can work on any sprint in parallel.
3. **Write and run:** specs go to `tests/generated/<STORY>/`, tagged `@sprint-<n> @epic-<EPIC> @story-<STORY>`. **Run** on a story, epic or sprint (`POST /api/workitems/:key/run`) runs exactly that scope.
4. **Raise PR:** the server re-validates every spec of the story first. It then commits *only* files under the spec root to the story branch and opens or updates the PR, with labels (`ai-generated-tests`, `sprint-n`, `epic:…`, `story:…`), reviewers, the last run's results and a review checklist.

### Slack notification when a PR is raised

Every time TestForge raises a PR (UI **Raise PR** or MCP `testforge_raise_pull_request`), it posts a message to Slack containing:
- the PR link and the story title;
- the branch → base branch;
- sprint, epic, story and reviewers;
- the last TestForge run for the story (pass/fail/flaky counts);
- the spec files;
- a **Review PR** button.

Setup (admin):
1. Create a Slack incoming webhook for the review channel and save it as secret **`SLACK_PR_WEBHOOK_URL`** (Environments & CI → Secrets). If that secret is absent, the failure-alert hook `SLACK_WEBHOOK_URL` is used.
2. Go to Integrations → **Slack PR notifications**. Here you can enable it, choose whether updates to an open PR also post, set mentions (`@here`, member IDs `U…`, user-group IDs `S…`), and tick *Send a test message*.
3. Optional: set `TF_PUBLIC_URL` (the address teammates use for TestForge) to add an **Open TestForge run** button.

Only `https://hooks.slack.com/…` webhooks are accepted. Story titles are escaped, so they can't inject mentions or links.

A Slack outage never blocks a PR. The result reports `notification: {sent | skipped | error}`, and the UI shows a separate warning when the message couldn't be sent.

Guarantees, enforced in code:
- Writes to `main`, `master`, `develop`, `release/*`, `hotfix/*` and `gh-pages` are refused.
- Branch names are checked against the pattern above.
- Ref updates never force (`force: false`).
- Without a GitHub configuration, branches are only recorded locally and Raise PR explains what is missing.

## CI/CD (`.github/`)

| Workflow | Trigger | What it does |
|---|---|---|
| `pr-tests.yml` | pull request → `main`/`develop` | Branch policy: generated specs must come from a story branch and touch only that story. It then runs typecheck, the **same guardrails** as the UI (`npm run validate:generated`), `--list`, the story's tests on chromium/firefox/webkit, a sharded regression (3 browsers × 2 shards) and the API project. Finally it merges one HTML report and posts or updates a PR comment with the results. |
| `nightly-regression.yml` | 01:00 UTC, or manual (URL and grep inputs) | Full suite × 5 projects × 3 shards plus the API project, with retries and flaky classification; webhook/email through the summary reporter; one merged report. |
| `visual-baselines.yml` | manual | Regenerates Linux baselines and opens them as a **PR** for review. |
| `direct-push-guard.yml` | push to protected branches or `test/**` | Opens a `policy-violation` issue and fails if a commit reaches a protected branch without a merged PR (for example an admin bypass). Also validates story branch names. |
| `docker-publish.yml` | push to `main`, `v*` tags | Builds the control-plane image and publishes it to `ghcr.io/<owner>/<repo>`. |

Turn on server-side enforcement once with an admin token:

```bash
GITHUB_TOKEN=<admin token> npm run branch-protection -- --repo owner/name --branch main --branch develop
```

This applies:
- PR required, with approval + **CODEOWNERS** review, stale-review dismissal and last-push approval;
- the PR checks above required and branches kept up to date;
- linear history, no force push, no deletion;
- the same rules for admins.

Edit `.github/CODEOWNERS` with your teams first.

Repository settings used by the workflows:
- **Secrets:** `TF_ADMIN_USER`, `TF_ADMIN_PASS`, `TF_CUSTOMER_USER`, `TF_CUSTOMER_PASS`, `TF_WEBHOOK_URL`, `TF_SMTP_URL`.
- **Variables:** `TF_PR_BASE_URL`, `TF_NIGHTLY_BASE_URL`, `TF_EMAIL_TO`.

Without these settings CI tests the bundled demo app.

To start runs on a deployed control plane from another pipeline, call `POST /api/hooks/trigger` with `Authorization: Bearer $TF_TRIGGER_TOKEN` and a body like `{"types":["smoke"],"browsers":["chromium"],"envId":"staging"}`.

> Visual baselines are stored per OS (`…-win32.png`, `…-linux.png`). PR CI skips `@visual` and `@perf`. Run *Update visual baselines (PR)* once to commit the Linux set.

## Scripts

| Command | Purpose |
|---|---|
| `npm run setup` | Install dependencies and browsers. |
| `npm start` / `npm run dev` | Control plane (dev mode watches for changes). |
| `npm run demo` | Demo target app on :4100. |
| `npm run mcp` | MCP server on stdio (editors start it for you). |
| `npm run typecheck` | All four workspaces. |
| `npm run test:server` | Control-plane unit tests: access control and roles, PR-only guard, spec guardrails, run arguments, retention. Run in the PR gate. |
| `npm run validate:generated -- [STORY…]` | CI guardrail gate for AI specs. |
| `npm run branch-protection -- --repo o/r` | Apply PR-only protection. |
| `npm test`, `npm run test:smoke`, `npm run test:regression` | CLI runs (optional). `framework/package.json` has one script per type, plus `auth:refresh` and `test:visual:update`. |

## Environment variables

See `.env.example`, which documents every variable. The main ones:

| Variable | Used by | Meaning |
|---|---|---|
| `PORT` | server | UI, REST and WebSocket (4000). |
| `TF_HOST`, `TF_ALLOWED_HOSTS` | server | Network access control (see above). |
| `TF_API_TOKEN`, `TF_RUNNER_TOKEN`, `TF_VIEWER_TOKEN`, `TF_ACCESS_TOKENS` | server | Tokens and roles (see above). |
| `TF_PUBLIC_URL` | server | Public address of the UI, used for links in Slack PR messages. |
| `TF_ARTIFACT_RETENTION_DAYS`, `TF_RUN_RETENTION_DAYS`, `TF_RUN_RETENTION_MAX`, `TF_RUN_RETENTION_KEEP` | server | Run retention. |
| `TF_SECRET_KEY` | server | Key material for AES-256-GCM encryption of credentials and secrets. **Set it, and keep it stable.** |
| `TF_MAX_CONCURRENT_RUNS` | server | Runs beyond this are queued. |
| `TF_TRIGGER_TOKEN` | server | Bearer token for `/api/hooks/trigger`. If empty, the hook is off. |
| `TF_DATA_DIR` | server | Where runs, settings and artifacts are stored (`server/data`). |
| `TF_LIVE_SCREENCAST` | server | Stream Chromium frames to the Live view. |
| `BASE_URL`, `TF_ENV_ID` | framework | Target and storageState namespace (the UI sets these per run). |
| `TF_ADMIN_USER/PASS`, `TF_CUSTOMER_USER/PASS` | framework | Role credentials. Default to the demo accounts when the target is the demo app. |
| `TF_AUTH_MAX_AGE_MIN` | framework | How long a stored session is reused before logging in again. |
| `TF_TRACE`, `TF_WORKERS`, `TF_RETRIES` | framework | Execution knobs. |
| `TF_PERF_*`, `TF_VISUAL_*` | framework | Performance budgets and visual tolerance. |
| `TF_WEBHOOK_URL`, `TF_SMTP_URL`, `TF_EMAIL_TO/FROM` | summary reporter | Failure notifications. |
| `TF_AI_EXTRA_HOSTS` | server | Extra HTTPS hosts allowed as AI provider endpoints (comma-separated). |
| `TF_TRACKER_EXTRA_HOSTS` | server | Jira hosts allowed besides `*.atlassian.net` (Jira Data Center). |
| `TF_MANAGER_USER/PASS` | framework | Workplace manager account (defaults to the demo account). |
| `DEMO_BUGS` | demo-app | `1` turns on the seeded Workplace defects. |
| `TESTFORGE_URL`, `TESTFORGE_TOKEN` | mcp | Where the MCP server finds the control plane. |

Integration keys are **not** environment variables. They are secrets in the encrypted vault (Environments & CI → Secrets):
- **AI providers:** `ANTHROPIC_API_KEY`, `GITHUB_MODELS_TOKEN`, `GEMINI_API_KEY`, `XAI_API_KEY`
- **GitHub:** `GITHUB_TOKEN`, `GITHUB_ISSUES_TOKEN`
- **Jira:** `JIRA_API_TOKEN`
- **Chat:** `SLACK_WEBHOOK_URL`, `SLACK_PR_WEBHOOK_URL`, `GOOGLE_CHAT_WEBHOOK_URL`, `TEAMS_WEBHOOK_URL`
- **BrowserStack:** `BROWSERSTACK_USERNAME`, `BROWSERSTACK_ACCESS_KEY`

## REST API (all under `/api`)

When tokens are configured, send `Authorization: Bearer <token>`. The role column is the minimum role needed. In local mode, everything is allowed.

| Area | Endpoint | Role |
|---|---|---|
| Auth | `GET /auth/status` (your name, role, permissions), `POST /auth/login` `{token}`, `POST /auth/logout` | public |
| Runs | `GET /runs`, `/runs/latest`, `/runs/:id/status`, `/runs/:id`, `/runs/:id/report` | viewer |
| | `POST /runs/start` `{envId\|targetUrl, types[], browsers[], devices[], app:{buildId,targets[]}, files[], grep, workers, retries, trace, shard}` | runner |
| | `POST /runs/:id/abort`, `POST /runs/:id/tests/:testId/flag`, `POST /runs/:id/retest` `{testIds[]?}` | runner |
| Exploratory | `GET /runs/:id/findings` (with filed bugs) | viewer |
| | `POST /explore`, `POST /runs/:id/findings/:fid/file` `{tracker}` | runner |
| Trackers | `GET /trackers`, `/trackers/:id/epics`, `/trackers/:id/epics/:key/stories` | viewer |
| | `POST /trackers/:id/import` `{epic, stories[]?, sprint?, createBranches}` | runner |
| | `PATCH /trackers/:id` | admin |
| Chat | `GET /chat`, `GET /chat/digest/:period` (daily\|weekly\|monthly) | viewer |
| | `PATCH /chat/:id`, `POST /chat/:id/test`, `POST /chat/digest` `{period, channel?}` | admin |
| Test plans | `GET /testplans`, `GET /testplans/:id`, `GET /testplans/:id/export?format=xlsx\|md\|csv` | viewer |
| | `POST /testplans/upload?name=&docType=&product=&mode=rules\|ai&provider=` (raw file body), `POST /testplans/text` `{text, name?, docType?, product?, mode?, provider?}`, `DELETE /testplans/:id` | runner |
| AI providers | `GET /ai/providers`, `GET /ai/prompt` | viewer |
| | `POST /ai/generate` | runner |
| | `PATCH /ai/providers/:id`, `POST /ai/providers/:id/test` | admin |
| Device Lab | `GET /devices`, `GET /devices/lab`, `GET /appium` | viewer |
| | `POST /devices/lab/refresh`, `POST /apps/upload?name=`, `POST /apps` | runner |
| | `POST /devices`, `DELETE /devices/:id`, `PATCH /devices/lab/settings`, `DELETE /apps/:id`, `POST /appium/drivers/:name`, `POST /appium/start`, `POST /appium/stop` | admin |
| Notifications | `GET /notifications`, `POST /notifications/read` | admin |
| QA agents | `GET /agents`, `/agents/catalogue` (suites, checks, templates), `/agents/:id`, `/agents/executions?agent=<id>`, `/agents/executions/:execId` | viewer |
| | `POST /agents`, `PATCH\|DELETE /agents/:id`, `POST /agents/:id/run`, `POST /agents/:id/abort` | runner |
| Visual | `POST /baselines/update` `{runId, testIds[]}` | admin |
| Catalog | `GET /catalog`, `/catalog/steps`, `/catalog/source` | viewer |
| | `POST /catalog/refresh` | runner |
| AI specs | `GET /generated`, `/generated/file`, `/authoring-guide`, `/framework-context` | viewer |
| | `POST /generated` (save), `POST /generated/validate` | runner |
| | `DELETE /generated` | admin |
| Work items | `GET /workitems`, `GET /github/status` | viewer |
| | `POST /workitems/branch`, `POST /workitems/:key/run`, `POST /workitems/:key/pr` | runner |
| Environments | `GET /environments` (credentials masked) | viewer |
| | `POST /environments/:id/auth/refresh`, `POST /environments/:id/probe` | runner |
| | `POST /environments`, `PUT\|DELETE /environments/:id` | admin |
| Settings | `GET\|POST /secrets`, `POST /secrets/:key/rotate`, `DELETE /secrets/:key` | admin |
| | `GET /integrations` | viewer |
| | `PATCH /integrations/:id`, `POST /integrations/slack-pr/test` | admin |
| | `GET /quarantine` | viewer |
| | `POST\|DELETE /quarantine` | admin |
| Audit | `GET /audit?limit=200&actor=<name>` | admin |
| Other | `GET /stats`, `GET /meta` | viewer |
| | `GET /health` | public |
| | `POST /hooks/trigger` (own `TF_TRIGGER_TOKEN`) | public |

A request without a valid token gets **401**. A request your role can't make gets **403** with a message such as `Your role (viewer) cannot do this; it needs the runner role.` Run artifacts (`/artifacts`, `/baselines`, the trace viewer) need viewer.

**WebSocket** `/ws` needs viewer: send `{"type":"subscribe","runId":"<id>"|"*"}` to receive `run:*`, `test:*`, `step:*`, `live:*` and `log` events.
