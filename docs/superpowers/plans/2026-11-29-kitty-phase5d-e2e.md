# Kitty Phase 5d: Playwright E2E Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Four two-person Playwright journeys (join, split and settle, live table, change an expense) run in Chromium
at phone size against the real Compose stack, in CI on relevant PRs and locally with one command.

**Architecture:**
- A Compose override runs the production images over plain HTTP on `kitty.localhost`, under its own project name
  (`kitty-e2e`), with secrets generated per run.
- A new pnpm package `e2e/` holds the Playwright config, helpers (Keycloak admin users, sign-in, money parsing) and
  one spec per journey.
- `.github/workflows/e2e.yml` builds the images, brings the stack up, runs the suite, uploads traces on failure and
  tears the stack down.

**Tech Stack:** Docker Compose, Caddy, Keycloak 26 (admin REST API), Next.js + Auth.js, .NET ledger,
`@playwright/test` (new; approved), TypeScript, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-11-29-kitty-phase5d-e2e-design.md`

## Global Constraints

- Compose project name `kitty-e2e`, never `kitty`, so the owner's local trial volumes are never touched by
  `down -v`.
- Plain HTTP at `http://kitty.localhost`. No production behaviour changes. Service settings use existing
  configuration values only.
- No secrets in the repo. `deploy/compose/e2e.env` is generated per run (random values) and git-ignored. The
  committed override holds no secrets.
- Images are built from the repo for the runner's platform, tagged `local/kitty-<svc>:e2e`, and never pulled from
  GHCR.
- `e2e/package.json` has **no** script named `test` (web CI runs `pnpm -r test`). The suite runs as `pnpm --filter
  e2e e2e`, and the one-command entry is `pnpm e2e` at the root.
- Playwright: one project (Chromium, `devices["Pixel 7"]`); `retries: process.env.CI ? 1 : 0`;
  `failOnFlakyTests: !!process.env.CI`; `trace: "on-first-retry"`; `screenshot: "only-on-failure"`; no
  `waitForTimeout`.
- Every test creates its own users (`e2e-<random>@kitty.test`, with firstName and lastName set, email verified, no
  required actions) and its own group. Two people means two `browser.newContext()`s.
- Selectors: accessible role or label first. `data-testid` only where neither identifies the element, and each one
  is added to the component, not as test logic.
- Every journey asserts money values that **both** people see.
- Every `uses:` is SHA-pinned with a version comment (already enforced for all workflows by
  `deploy/tests/test_security_workflows.py`). Workflow permissions: `contents: read`.

## Review Focus

1. **The stack isn't really ready when tests start.** Keycloak is still importing the realm, the ledger is
   migrating, or Caddy is up but the web app isn't, so the first test fails at random. Expect: the up script waits
   for each concrete readiness signal (the realm's OIDC discovery document, the ledger's `/api/health`, web's `/`)
   before returning. Task 1 checks that.
2. **A journey passes without checking anything that matters** (for example the page loaded but the balance is
   wrong). Expect: each journey asserts both people's money values, and is shown to fail when an expected amount is
   changed. Tasks 3–6 each include that check.
3. **Live updates checked by reloading.** The table test would then pass even if the WebSocket were broken. Expect:
   the other person's claim appears with **no** `page.reload()` or navigation in that context. Task 5 asserts this.
4. **Test state leaks between runs or parallel workers** (shared users, shared group, or a name collision).
   Expect: random identities per test, and the suite passes run twice in a row with `--workers=2` on the same stack.
   Task 6 checks that.
5. **Teardown deletes the wrong data, or never happens.** Expect: `down -v` only ever targets project `kitty-e2e`
   (the up and down scripts hard-code it), and CI tears down with `if: always()`. Task 7 tests both.

---

### Task 1: The E2E stack (override, secrets, up and down)

**Files:**
- Create: `deploy/compose/e2e.override.yml`, `deploy/compose/e2e-up.sh`, `deploy/compose/e2e-down.sh`
- Modify: `.gitignore` (`deploy/compose/e2e.env`), `deploy/compose/RUNBOOK.md` (a short "E2E stack" section)
- Test: `deploy/tests/test_e2e_stack.py`

**Interfaces:**
- Produces:
  - `deploy/compose/e2e-up.sh` (no arguments): generates `e2e.env` if it's missing, builds `local/kitty-{ledger,web,ai,pulse}:e2e`
    unless `E2E_SKIP_BUILD=1`, runs `docker compose -p kitty-e2e -f docker-compose.yml -f e2e.override.yml --env-file e2e.env up -d`,
    waits for readiness, and prints `E2E stack ready at http://kitty.localhost`.
  - `deploy/compose/e2e-down.sh`: `docker compose -p kitty-e2e … down -v`.
  - Env for Playwright, read from `e2e.env`: `E2E_BASE_URL=http://kitty.localhost`, `E2E_KEYCLOAK_ADMIN_URL=http://127.0.0.1:8180/auth`,
    `KEYCLOAK_ADMIN_PASSWORD`.

- [ ] **Step 1: Write failing tests** in `deploy/tests/test_e2e_stack.py`. They parse the override and the scripts:
  - `test_e2e_stack_uses_its_own_project`: both scripts contain `-p kitty-e2e`, and neither contains `-p kitty `
    or relies on the base file's `name:`.
  - `test_e2e_stack_is_plain_http_on_kitty_localhost`: the override sets the Keycloak, web and ledger values that
    name the public URL (`KC_HOSTNAME`, `KITTY_PUBLIC_URL`, `AUTH_URL`, `AUTH_KEYCLOAK_ISSUER`, `LEDGER_PUBLIC_URL`,
    the ledger's `Auth__Authority`) to `http://kitty.localhost…`, and the Caddy site address is `http://`.
  - `test_e2e_images_are_local`: every service image in the merged config
    (`docker compose -p kitty-e2e -f … config` with a dummy env) starts with `local/` and ends with `:e2e`. Skip if
    Docker is missing.
  - `test_e2e_env_is_ignored_and_generated`: `.gitignore` ignores `deploy/compose/e2e.env`, and `e2e-up.sh`
    generates it with `openssl rand`, not fixed values.
- [ ] **Step 2: Run them.** `uv run -q --with pytest --with pyyaml pytest deploy/tests/test_e2e_stack.py -q`.
  Expected: FAIL (the files are missing).
- [ ] **Step 3: Implement.**
  - The Caddy site needs an `http://` address while the network alias stays a bare host name. Pass Caddy a
    separate variable (for example `KITTY_SITE=http://kitty.localhost` with the Caddyfile using
    `{$KITTY_SITE:{$KITTY_HOST}}`). If that touches `deploy/compose/Caddyfile`, the default must stay exactly
    today's behaviour; prove it with a test that production's rendering is unchanged.
  - Keep pulse, Redpanda and Azurite (the ledger depends on them) and ai if something depends on it. Remove
    nothing the base file needs.
  - Set `KITTY_VERIFY_EMAIL=false`.
  - Readiness waits, each with a timeout and a clear failure message that dumps
    `docker compose … ps` and the last logs:
    - `http://kitty.localhost/auth/realms/kitty/.well-known/openid-configuration` returns 200 with the
      `http://kitty.localhost` issuer;
    - `http://kitty.localhost/api/health` returns 200;
    - `http://kitty.localhost/` returns 200 or 307.
  - The hosts file isn't needed: `*.localhost` resolves to 127.0.0.1 in browsers and curl. If Windows curl doesn't
    resolve it, use `--resolve`.
- [ ] **Step 4: Run the tests** (expected: pass), then run `deploy/compose/e2e-up.sh` for real. Expected: it
  prints the ready line. Run `deploy/compose/smoke.sh` only if it supports HTTP; otherwise use the curl checks
  above. Then run `e2e-down.sh` and check `docker volume ls` shows no `kitty-e2e_*` volumes and that `kitty_*`
  volumes are untouched.
- [ ] **Step 5: Commit.** `feat(deploy): a local e2e compose stack over plain http on kitty.localhost`

### Task 2: The `e2e` package, helpers and a sign-in smoke test

**Files:**
- Create:
  - `e2e/package.json` (name `e2e`, private; scripts `e2e: playwright test` and `typecheck: tsc --noEmit`);
  - `e2e/tsconfig.json`, `e2e/playwright.config.ts`;
  - `e2e/support/keycloak.ts`, `e2e/support/people.ts`, `e2e/support/money.ts`;
  - `e2e/tests/sign-in.spec.ts`, `e2e/README.md`.
- Modify: `pnpm-workspace.yaml` (add `e2e`), the root `package.json` (`"e2e": "bash deploy/compose/e2e-up.sh && pnpm --filter e2e e2e; s=$?; bash deploy/compose/e2e-down.sh; exit $s"` or an equivalent script file), `.gitignore` (`e2e/test-results/`, `e2e/playwright-report/`)

**Interfaces:**
- Produces:
  - `createUser(): Promise<Person>`, where `Person = { email: string; password: string; firstName: string; lastName: string; displayName: string }`.
    It creates the user through the admin REST API: a token from the master realm's `admin-cli` client, then
    `POST /admin/realms/kitty/users` with `enabled`, `emailVerified: true`, `requiredActions: []` and a
    non-temporary password.
  - `signIn(page: Page, person: Person): Promise<void>`: starts at `/`, follows the app's sign-in button to the
    Keycloak page, fills in email and password, submits, and waits until the app shows it's signed in.
  - `twoPeople(browser: Browser): Promise<{ thandi: Actor; sipho: Actor; close(): Promise<void> }>`, where
    `Actor = { person: Person; page: Page }`. Each actor has its own context and is signed in.
  - `money.ts` exports `zar(minor: number): RegExp`, which
    matches how the app formats an amount (for example `R150.00` or `R 150,00`; check the app's formatter in
    `packages/money` and match it exactly).

- [ ] **Step 1: Write the failing smoke test** `sign-in.spec.ts`: `test("a new person can sign in and sees their groups page")`.
  `createUser`, then `signIn`, then expect the groups page's heading to be visible.
- [ ] **Step 2: Run it.** With the stack up: `pnpm --filter e2e e2e`. Expected: FAIL (the helpers aren't
  implemented, or the package isn't installed).
- [ ] **Step 3: Implement** the config (from Global Constraints, `baseURL` from `E2E_BASE_URL`, reading
  `deploy/compose/e2e.env` when the env isn't set), the helpers, the README (how to run it, what it needs) and the
  workspace wiring. Install with `pnpm add -D @playwright/test --filter e2e` (exact version, the latest release)
  and `pnpm --filter e2e exec playwright install chromium`.
- [ ] **Step 4: Run it.** Expected: PASS. Also run `pnpm -r typecheck` and `pnpm -r test` (expected: web's tests
  still pass and e2e runs no tests there), and `pnpm --filter web build`.
- [ ] **Step 5: Commit.** `feat(e2e): playwright package with keycloak users and a sign-in check`

### Task 3: Journey 1, join

**Files:** Create `e2e/tests/join.spec.ts`. Possibly modify web components to add a `data-testid` (each one
justified in the commit message).

**Interfaces:** Consumes `twoPeople`, `createUser`, `signIn` (Task 2).

- [ ] **Step 1: Write** `test("Sipho joins Thandi's group from her invite link")`:
  - Thandi creates a group named `Braai <random>` and gets its invite link (from wherever the app offers it:
    members page or group page).
  - Sipho opens the link and joins.
  - Both pages show the group with both display names as members.
- [ ] **Step 2: Run it.** If it passes at once, prove it bites: change the expected member name to a wrong one,
  run it (expected: FAIL on that assertion), then restore it. If it fails for a selector reason, add the minimal
  accessible name or `data-testid`.
- [ ] **Step 3: Run it again.** Expected: PASS. **Step 4: Commit.** `test(e2e): two people join a group by invite link`

### Task 4: Journey 2, split and settle

**Files:** Create `e2e/tests/split-and-settle.spec.ts`. Optionally create `e2e/support/group.ts` with
`groupWithTwo(browser): Promise<{ thandi; sipho; groupId: string; close }>`, built from Task 3's steps, so later
journeys don't repeat the join.

- [ ] **Step 1: Write** `test("an equal split and a payment settle the group for both people")`:
  - Thandi adds "Dinner", R300.00, paid by Thandi, split equally between both.
  - Both group pages show Sipho owing Thandi R150.00, from each person's point of view (whatever wording the app
    uses for "you owe" and "owes you").
  - Sipho opens Settle up and clicks "Mark as paid" for R150.00 to Thandi.
  - Both pages show the group as settled (no balance owing).
- [ ] **Step 2: Run it, and prove it bites** (expect R151.00 → FAIL, then restore).
- [ ] **Step 3: Run it.** Expected: PASS. **Step 4: Commit.** `test(e2e): an equal split and a payment settle up`

### Task 5: Journey 3, live table

**Files:** Create `e2e/tests/live-table.spec.ts`.

- [ ] **Step 1: Write** `test("two phones claim items live and the confirmed bill splits them")`:
  - Thandi starts a table bill on the group, with Burger R120.00, Salad R80.00, Chips R40.00 and a tip of R24.00
    (or the app's nearest equivalent charge).
  - Both have the table open.
  - Sipho claims Salad, and Thandi's page shows Sipho on Salad. Thandi claims Burger, and Sipho's page shows
    Thandi on Burger. **No `reload()` or `goto` on the observing page between the claim and the assertion.**
  - Chips stays unclaimed.
  - Before confirming, read the preview shares. Then Thandi confirms.
  - The resulting expense's shares equal the preview. Work out the expected values from the ledger's itemized
    split: unclaimed items are shared between the claimers, and the tip is proportional. Write them as literal
    amounts in the test, with the arithmetic in a comment.
  - Both group pages show the same resulting balance.
- [ ] **Step 2: Run it, and prove it bites twice:**
  1. Change an expected share → FAIL.
  2. To prove the live update is what's tested, check that the assertion has no reload before it, and run once with
     the observing page's WebSocket blocked (`context.route` on the live-table path, or
     `page.routeWebSocket`, to abort it). Expected: FAIL on the live assertion.

  Restore both.
- [ ] **Step 3: Run it.** Expected: PASS. **Step 4: Commit.** `test(e2e): two phones claim a table bill live`

### Task 6: Journey 4, change an expense, and the suite as a whole

**Files:** Create `e2e/tests/change-expense.spec.ts`.

- [ ] **Step 1: Write** `test("editing and deleting an expense updates both people's balance")`:
  - Thandi adds "Petrol", R200.00, split equally (Sipho owes R100.00 on both pages).
  - Thandi edits it to R260.00 (Sipho owes R130.00 on both).
  - Thandi deletes it (settled on both).
- [ ] **Step 2: Run it, and prove it bites** (a wrong amount → FAIL, then restore). **Step 3: Run the whole
  suite twice on the same stack** with `--workers=2`. Expected: PASS both times, with no flaky entries.
- [ ] **Step 4: Commit.** `test(e2e): editing and deleting an expense updates both views`

### Task 7: CI workflow and docs

**Files:**
- Create: `.github/workflows/e2e.yml`
- Modify: `deploy/tests/test_e2e_stack.py` (workflow tests), `deploy.yml`'s `paths` (add `.github/workflows/e2e.yml`
  and `deploy/compose/e2e*`, so the tests run when these change), and the root `README.md` (one line on
  `pnpm e2e`, if the README lists commands)

- [ ] **Step 1: Write failing tests** in `test_e2e_stack.py`:
  - `test_e2e_workflow_runs_on_relevant_prs`: `on.pull_request.paths` includes `apps/web/**`,
    `services/ledger/**`, `packages/**`, `contracts/**`, `deploy/compose/**`, `infra/keycloak/**`, `e2e/**` and
    the workflow file itself; `workflow_dispatch` is present; permissions are `contents: read`.
  - `test_e2e_workflow_always_tears_down_and_keeps_evidence`:
    - a step running `e2e-down.sh` has `if: always()`;
    - an `actions/upload-artifact` step with `if: failure()` uploads `e2e/playwright-report` and
      `e2e/test-results`;
    - a step dumps `docker compose -p kitty-e2e … logs` on failure;
    - the job has a `timeout-minutes` of 30 or less.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement `e2e.yml`.**
  - Steps: checkout; pnpm and Node setup as in `web.yml`; `pnpm install --frozen-lockfile`; Playwright Chromium
    with deps; `deploy/compose/e2e-up.sh`; `CI=1 pnpm --filter e2e e2e`; the evidence steps; teardown.
  - Image builds use buildx with the GHA cache, scoped per service (`scope=e2e-<svc>`), to keep runs well under
    20 minutes.
- [ ] **Step 4: Run the tests** (expected: pass). Push the branch, open the PR, and watch the `e2e` run. Expected:
  green, in under 20 minutes. If CI fails where local passed, read the uploaded trace, fix the cause, and ledger it.
- [ ] **Step 5: Commit** (before pushing). `feat(ci): playwright e2e against the compose stack on relevant prs`
