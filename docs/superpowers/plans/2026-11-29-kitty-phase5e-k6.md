# Kitty Phase 5e: k6 Load Test Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An on-demand k6 load test against the E2E Compose stack: about 50 real Keycloak users in groups of 4, using
the ledger API. It has pass/fail thresholds on errors and p95 latency, plus a money check that every group's
balances sum to zero. It runs from `pnpm load` locally and from `load.yml` (workflow_dispatch) in CI.

**Architecture:**
- `load/kitty.js` is the k6 script:
  - `setup()` creates a token client and users through Keycloak's admin API, and groups through the ledger API;
  - each iteration is one person's visit;
  - `teardown()` checks the money.
- `load/run.sh` brings up the E2E stack, runs k6 from the pinned `grafana/k6` image on the stack's Docker network,
  then always tears down.
- CI installs the pinned, checksum-verified k6 binary instead.

**Tech Stack:** k6 (new dependency; approved), the JavaScript k6 runtime (no npm), Docker Compose (the E2E stack
from phase 5d), the Keycloak admin REST API, GitHub Actions, pytest (for the shape tests).

**Spec:** `docs/superpowers/specs/2026-11-29-kitty-phase5e-k6-design.md`

## Global Constraints

- One pinned k6 version, in `load/K6_VERSION`, read by both `load/run.sh` (Docker tag `grafana/k6:<ver>`) and
  `load.yml` (the release binary, `sha256sum -c` against the release's checksums file).
- Target: the E2E stack only (`http://kitty.localhost`, Compose project `kitty-e2e`). Nothing points at production.
- No change to `infra/keycloak/kitty-realm.json` or to production configuration. The `kitty-load` client is created
  at run time through the admin API.
- Thresholds, exactly:
  - `http_req_failed: rate<0.01`;
  - `http_req_duration{kind:read}: p(95)<500`;
  - `http_req_duration{kind:write}: p(95)<800`;
  - `checks: rate>0.99`.
- Profile `full`: `ramping-vus` 0→50 over 1m, hold 50 for 3m, down to 0 over 30s.
  Profile `smoke` (for development): 4 VUs for 20s. Chosen with the `LOAD_PROFILE` env var; `full` is the default.
- Each VU makes at most 20 writes a minute, under the ledger's 60 per minute per user.
- Every write sends an `Idempotency-Key`. Every request is tagged `kind: read` or `kind: write` (setup requests are
  tagged `kind: setup`, and setup is excluded from the thresholds).
- The money check in `teardown()`: for every load group, the sum of `netMinor` over all members and currencies in
  `GET /groups/{id}/balances` must be exactly 0. Otherwise `teardown()` throws, so k6 exits non-zero.
- No thresholds loosened to make a run pass. A failure on today's `main` is reported with its numbers.
- Secrets come only from `deploy/compose/e2e.env`. No secret is printed in logs or the summary.

## Review Focus

1. **A run that "passes" while the API rejects everything** (401s from a bad audience, or 429s), because the
   thresholds only watch latency. Expect `http_req_failed` and `checks` to catch it: each check asserts the status
   code it expects. Task 2 proves this by breaking the token's audience once.
2. **Tokens expiring during the run** (Keycloak's default token life is 5 minutes, and setup plus the run is about
   5 minutes). The tail of the run would then be all 401s. Expect setup to request tokens with a lifetime that covers
   the run (for example a client-level access token lifespan of 15 minutes), or a refresh. Task 2 pins it.
3. **The money check passes trivially** (no groups, or it never runs). Expect it to fail on a sabotaged sum, and to
   fail if it found no groups. Task 2 proves both.
4. **Setup is slowed or blocked** by Keycloak's brute-force protection or request bursts, so the run starts with too
   few users. Expect setup to fail loudly if it can't create all users and groups, never to continue with fewer.
   Task 2.
5. **The local run leaves the stack up after a failure, or runs against a stale stack.** Expect `load/run.sh` to
   always tear down and to reuse `e2e-up.sh`'s readiness. Task 1 pins it.

---

### Task 1: k6 pin, the local runner and the shape tests

**Files:**
- Create: `load/K6_VERSION`, `load/run.sh`, `load/README.md`, `deploy/tests/test_load.py`
- Modify: the root `package.json` (`"load": "bash load/run.sh"`), and `deploy.yml`'s `paths` (add `load/**` and
  `.github/workflows/load.yml`, so the shape tests run when these change)

**Interfaces:**
- Produces:
  - `load/run.sh [k6 args…]`: `e2e-up.sh`, then
    `docker run --rm --network kitty-e2e_default -v "$PWD/load:/load" -e BASE_URL=http://kitty.localhost -e KEYCLOAK_ADMIN_URL=http://keycloak:8080/auth -e KEYCLOAK_ADMIN_PASSWORD -e LOAD_PROFILE grafana/k6:$(cat load/K6_VERSION) run --summary-export /load/out/summary.json /load/kitty.js`,
    then `e2e-down.sh` always. It exits with k6's status.
  - The env contract for `kitty.js`: `BASE_URL`, `KEYCLOAK_ADMIN_URL`, `KEYCLOAK_ADMIN_PASSWORD`, `LOAD_PROFILE`.

- [ ] **Step 1: Write failing tests** in `deploy/tests/test_load.py`:
  - `test_k6_version_is_pinned_once`: `load/K6_VERSION` is one line matching `^v?\d+\.\d+\.\d+$`, and `run.sh`
    reads it (no other literal version in `run.sh`).
  - `test_local_run_always_tears_down`: `run.sh` calls `e2e-up.sh` and `e2e-down.sh`; the down call runs on every
    path (a `trap … EXIT`, or an explicit call after capturing the status); the script exits with k6's status.
  - `test_load_targets_only_the_e2e_stack`: no `kitty-split.duckdns.org` and no `https://` in `load/`.
- [ ] **Step 2: Run them.** Expected: FAIL (the files are missing).
- [ ] **Step 3: Implement.** Pin the latest k6 release that is at least 2 weeks old (check its date with
  `gh release view --repo grafana/k6`). Write `run.sh` per Interfaces. Find the Docker network name with
  `docker network ls` after `e2e-up.sh`; it should be `kitty-e2e_default`. `README.md` covers what it does, how to
  run it, the thresholds and `LOAD_PROFILE`. `.gitignore` adds `load/out/`.
- [ ] **Step 4: Run the deploy tests.** Expected: pass. **Step 5: Commit.** `feat(load): pinned k6 and a local runner on the e2e stack`

### Task 2: The k6 script (setup, the visit, the money check)

**Files:**
- Create: `load/kitty.js`, `load/lib/keycloak.js`, `load/lib/ledger.js`

**Interfaces:**
- Consumes: Task 1's env contract and `run.sh`.
- Produces:
  - `load/lib/keycloak.js`:
    - `adminToken(): string`;
    - `ensureLoadClient(admin): void`: confidential client `kitty-load`, direct access grants on, an audience mapper
      adding `kitty-ledger`, and an access token lifespan of 900 s on the client;
    - `createUser(admin, i): {email, password}`;
    - `userToken(user): string` (password grant on `kitty-load`).
  - `load/lib/ledger.js`: thin wrappers (`listGroups`, `getBalances`, `listExpenses`, `addEqualExpense`,
    `recordSettlement`, `createGroup`, `createInvite`, `acceptInvite`), each tagging its request `kind`.
  - `kitty.js` exports `options` (profiles and thresholds from Global Constraints), `setup()`, `default(data)` and
    `teardown(data)`.

- [ ] **Step 1: Write the script with the `smoke` profile first.**
  - `setup()`:
    1. Creates the client.
    2. Creates `ceil(maxVUs/4)*4` users with random emails `load-<random>@kitty.test`.
    3. Groups them in fours: member 0 creates the group (base currency ZAR) and invites, and the other three accept.
    4. Returns `[{token, groupId, memberIds}]` per user.

    It throws if any user or group fails.
  - `default(data)`: VU `__VU` uses `data.users[(__VU-1) % n]`, then:
    - always: list groups, get balances, list expenses;
    - with probability 0.25: add an equal expense of R10.00–R500.00 split between all four;
    - with probability 0.05: record a settlement from this member to another for R1.00–R50.00.

    `check` each response's expected status, then `sleep` 2–5 s (keeping writes ≤ 20 a minute).
  - `teardown(data)`: for each distinct group, sum `netMinor` and `check` that it is 0. Throw if any sum isn't 0,
    or if there are no groups.
- [ ] **Step 2: Run the smoke profile.** `LOAD_PROFILE=smoke pnpm load`. Expected: all thresholds pass, the
  money check passes, exit 0.
- [ ] **Step 3: Prove it bites (restore after each):**
  1. Remove the audience mapper → most requests 401 → `http_req_failed` and `checks` fail, exit ≠ 0.
  2. Make teardown sum `netMinor + 1` → the money check fails, exit ≠ 0.
  3. Set the read p95 threshold to `<1` → the threshold fails.

  Record each in the ledger.
- [ ] **Step 4: Run the full profile once** (`pnpm load`). Expected: pass. Record p95 for reads and writes, the
  failure rate, the iteration count and the duration in the ledger. If a threshold fails on today's code, don't
  loosen it: record the numbers as a finding and investigate the cause.
- [ ] **Step 5: Commit.** `feat(load): k6 load test with real users, thresholds and a money check`

### Task 3: The CI workflow

**Files:**
- Create: `.github/workflows/load.yml`
- Modify: `deploy/tests/test_load.py`

- [ ] **Step 1: Write failing tests:**
  - `test_load_workflow_is_on_demand_only`: `on` has exactly `workflow_dispatch` (with an optional `profile` input,
    `full` or `smoke`, default `full`); permissions are `contents: read`.
  - `test_load_workflow_verifies_k6_and_keeps_results`:
    - the install step reads `load/K6_VERSION` and runs `sha256sum -c`;
    - a step appends k6's summary to `$GITHUB_STEP_SUMMARY`;
    - `actions/upload-artifact` uploads `load/out`, with `if: always()`;
    - `e2e-down.sh` runs with `if: always()`;
    - `timeout-minutes` ≤ 30.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement `load.yml`.**
  - Build the images and start the stack as `e2e.yml` does (the same cached build steps and `e2e-up.sh` with
    `E2E_SKIP_BUILD=1`).
  - Install k6 from `https://github.com/grafana/k6/releases/download/<ver>/k6-<ver>-linux-amd64.tar.gz` and its
    checksums file.
  - Run `k6 run --summary-export load/out/summary.json load/kitty.js` with `BASE_URL=http://kitty.localhost`,
    `KEYCLOAK_ADMIN_URL=http://127.0.0.1:8180/auth`, the admin password from `deploy/compose/e2e.env`, and
    `LOAD_PROFILE` from the input. kitty.localhost resolves on the runner; if it doesn't, add an `/etc/hosts` line.
  - Then the summary step, the artifact and teardown.
- [ ] **Step 4: Run the deploy tests.** Expected: pass. **Step 5: Commit.** `feat(ci): on-demand k6 load test workflow`
- [ ] **Step 6: After merge** (dispatch needs the workflow on the default branch): dispatch `load.yml` on `main`
  with profile `full`. Expected: green, with the summary showing the thresholds. Record the CI numbers.
