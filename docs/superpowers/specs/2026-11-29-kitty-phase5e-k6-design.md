# Kitty Phase 5e: k6 load test (design)

Approved by the owner on 2026-11-29, who left the choices to the builder ("continue").
Parent: `2026-11-15-kitty-design.md` §CI/CD ("k6 load test on demand").
Phase split: `2026-11-27-kitty-phase5a-k3s-design.md` §1.

## Why

Load testing is one of the skills Kitty exists to show (parent §1). What the owner gets from it is an answer to
**"did this change make Kitty slower, or break it under concurrency?"** The test is repeatable, has pass/fail
thresholds, and runs whenever the owner asks.

It isn't a capacity estimate for the production server.

## Goals

- **Real users, not one user hammering the API.**
  - About **50 virtual users (VUs)**, each a **real Keycloak user** created in k6's `setup()`.
  - Users are arranged in **groups of 4**, so writes to the same group overlap.
  - Each VU stays well under the ledger's write limit of 60 per minute per user
    (`Infrastructure/RateLimiting/WriteRateLimiting.cs`).
- **Traffic the apps really send**, to the ledger API through Caddy (`http://kitty.localhost/api/...`, the path the
  mobile app uses):
  - list my groups;
  - open a group's balances and expenses;
  - now and then add an equal-split expense (with an `Idempotency-Key`);
  - now and then record a settle-up.
- **Profile:** ramp up to 50 VUs over 1 minute, hold for 3 minutes, ramp down over 30 seconds.
- **Pass/fail thresholds:**
  - `http_req_failed` < 1%;
  - p95 < 100 ms for reads and < 200 ms for writes (tagged requests), on a GitHub runner. *Amended 2026-11-29,
    with the owner's OK:* first set at 500/800 ms; the first CI run measured 6.6/10.6 ms, so 500/800 only caught
    disasters. 100/200 leaves 15–20× for noisy runners and fails a real slowdown. The smoke profile keeps
    500/800: its ~20 writes make p95 the cold start (155 ms measured);
  - k6 `checks` > 99%.
- **The money stays right under concurrency.** In `teardown()`, every load group's balances must sum to exactly 0 in
  minor units. If not, the run fails.
- **Runs:**
  - in CI with a new `.github/workflows/load.yml`, `workflow_dispatch` only. The k6 summary goes in the job summary,
    and the full JSON results are uploaded as an artifact;
  - locally with `pnpm load`, reusing the E2E stack (`deploy/compose/e2e-up.sh` and `e2e-down.sh`).

## Non-goals

- **Production.** It would need test accounts in the real Keycloak, and would push load and data into friends' server
  and the Grafana free tier.
- Web page rendering (Next.js), the live-table WebSocket at scale, receipt scans, AI.
- Grafana Cloud k6 (limited free hours) and a dashboard. The summary is enough.
- Running on every PR (too slow and too noisy on shared runners).

## Anti-goals

- **A test that "passes" by not doing the work.** 429s, 401s and 5xx all count as failures. The thresholds aren't
  tuned to hide them, and the money check proves the writes landed.
- **Anything in production configuration or the realm file.** The load-test token client is created through the
  admin API in the E2E stack only.

## Approaches considered

1. **The E2E stack, on demand (chosen).** It's safe, repeatable, and reuses phase 5d's stack and its user-creation
   approach.
2. **Production with a gentle profile.** It gives real capacity numbers, but it would need production test accounts
   and would affect real users and Grafana usage. Rejected.
3. **Every PR.** It would catch regressions automatically, but load tests on shared runners are noisy and slow.
   Rejected; it stays on demand.

## Decided

- **k6** (new dependency, approved by the owner):
  - CI uses the release binary, verified against its checksums;
  - locally it runs from the official `grafana/k6` image at the same pinned version, so nothing is installed.
  - The version is pinned in one place that both read.
- **Scripts** live in `load/` (plain JavaScript, k6's runtime; no npm package).
- **Tokens:**
  - `setup()` uses the Keycloak admin API (as `e2e/support/keycloak.ts` does) to create a confidential client
    `kitty-load` that allows direct access grants and has the ledger audience. The ledger expects
    `Auth__Audience=kitty-ledger`, so the client gets that audience, for example through an audience mapper.
  - `setup()` then creates the users and gets each one's token with the password grant.
- **Group setup** happens in `setup()` too, through the same API the app uses:
  - one user per group creates it;
  - the other three join through an invite.
- **Thresholds** are as in Goals. A failed threshold or a failed money check makes `k6 run` exit non-zero, so the
  workflow fails.

## Left to the builder

- Exact request weights and think times, provided each VU stays under the write limit and reads dominate.
- How token expiry is handled within the 4.5-minute run. Keycloak's default token life is 5 minutes, so it may be
  enough; if not, refresh.
- Whether the realm's brute-force protection or a Keycloak limit gets in the way of creating 50 users and tokens
  quickly. Pace `setup()` if it does.
- If a threshold fails on today's `main`, report it as a finding with the numbers. Don't loosen the threshold to make
  the test pass.
