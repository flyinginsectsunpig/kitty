# Kitty load test (k6)

Answers one question: **did this change make Kitty slower, or break it under concurrency?** It runs on demand,
against the E2E stack (`http://kitty.localhost`, `deploy/compose/RUNBOOK.md` "E2E stack"), never against production.
Design: `docs/superpowers/specs/2026-11-29-kitty-phase5e-k6-design.md`.

**What it does** (`kitty.js`):
- **Setup:** creates about 50 real Keycloak users and puts them in groups of 4 (one creates the group, three join by
  invite). It also creates a token client, `kitty-load`, through the admin API in this stack only.
- **The run:** each virtual user is one of those people, visiting the way the apps do. They list their groups, open
  balances and expenses, and now and then add an expense or settle up (well under the ledger's 60 writes a minute per
  person).
- **The profile:** ramp to 50 people over 1 minute, hold for 3 minutes, ramp down over 30 seconds.

**It passes when:**
- under 1% of requests fail;
- p95 is under 100 ms for reads and 200 ms for writes (the first CI baseline was 6.6 ms and 10.6 ms). The 20-second
  smoke profile keeps 500/800 ms: with so few requests, its p95 is the stack's cold start;
- more than 99% of checks pass;
- **and** every group's balances still sum to exactly zero afterwards.

```bash
pnpm load                        # builds, starts the stack, runs, always stops it (needs Docker, ports 80/443 free)
LOAD_PROFILE=smoke pnpm load     # 4 people for 20 s: for working on the script
E2E_SKIP_BUILD=1 pnpm load       # reuse the images from the last build
```

k6 runs from the `grafana/k6` image at the version in `K6_VERSION`; nothing is installed. Results go to
`load/out/summary.json`. In CI: the **load** workflow (Actions → load → Run workflow).

## GET /me/plans (`me-plans.js`)

Answers one more question: **does the Plans feed stay fast and correct when many people open it?** `/me/plans` is
what the Plans tab and Home's Next up read. It builds a view of every group the caller is in, so it does more work
than the ledger reads above. Local only, on the same E2E stack.

- **Local only.** Before any request, `BASE_URL` must be `localhost`, `*.localhost`, `127.x.x.x` or `[::1]`, and
  `KEYCLOAK_ADMIN_URL` must be one of those or the stack's own `keycloak` service. A URL with credentials, a query
  or any other host stops the script (`localUrl` in `me-plans.mjs`).
- **Realistic, synthetic data.** Each user is in a flat of 4 (rent due within a week, an estimated electricity bill,
  a groceries budget, a shopping list with two items) and a trip of 4 made up of people from other flats (a trip fund
  asking R1,500 each, a fuel bill). All amounts are in rands. So every read covers two memberships, all four plan
  kinds and a mix of "needs you" and not.
- **Checks on every read:** 200; `Cache-Control: private, no-store`; only the caller's own groups, only open plans,
  every seeded plan exactly once with the right group, kind and `needsYou`, in the ledger's order (needs you first,
  then soonest due). Plans the calendar adds in the caller's own groups are allowed.
- **No sensitive logs.** Setup errors give the step and the HTTP status only, never a response body. A failed read
  prints at most one line per virtual user, naming a position and a field, never ids, names, amounts or tokens.
  Don't add `--http-debug`: it prints Authorization headers.
- **Profiles** (`LOAD_PROFILE`, default `smoke`):
  - `smoke`: one test user on their own, with a flat and a trip of their own, and one virtual user for 30 s. It needs
    nothing from any other run. It reuses the `kitty-load` client if the stack already has it, so it can run again
    on the same stack.
  - `full`: 24 users (6 flats, 6 trips), ramp to 24 virtual users over 30 s, hold 2 minutes, ramp down over 15 s. Each
    user reads, then waits 2 to 5 seconds.
- **It passes when** under 1% of requests fail, the `/me/plans` p95 and p99 are under 800/1,500 ms (smoke) or
  250/500 ms (full), checks pass (all of them in smoke, more than 99% in full) and at least one read happened. These
  limits are starting guesses, not measurements: **no `/me/plans` run has been recorded yet**. Set them from the
  first real full run.

`pnpm load` only runs `kitty.js`, so start the stack yourself and run k6 the same way `run.sh` does (Git Bash, from
the repository root):

```bash
bash deploy/compose/e2e-up.sh                                   # needs Docker and ports 80, 443, 127.0.0.1:8180 free
KEYCLOAK_ADMIN_PASSWORD="$(sed -n 's/^KEYCLOAK_ADMIN_PASSWORD=//p' deploy/compose/e2e.env)"; export KEYCLOAK_ADMIN_PASSWORD
version="$(tr -d '[:space:]' < load/K6_VERSION)"; mkdir -p load/out
MSYS_NO_PATHCONV=1 docker run --rm --network kitty-e2e_default -v "$(cd load && (pwd -W 2>/dev/null || pwd)):/load" \
  -e BASE_URL=http://kitty.localhost -e KEYCLOAK_ADMIN_URL=http://keycloak:8080/auth -e KEYCLOAK_ADMIN_PASSWORD \
  -e LOAD_PROFILE=smoke "grafana/k6:${version#v}" run --summary-export /load/out/me-plans-summary.json /load/me-plans.js
bash deploy/compose/e2e-down.sh                                 # always, when you're done
```

Use `LOAD_PROFILE=full` for the full run. The helpers have their own tests, with no stack or k6 needed:
`node --test load/me-plans.test.mjs`.

## Other offline scripts

- `planning-profile.mjs`: client-side JSON size and parse/encode timings for synthetic plan snapshots (see
  `docs/planning.md`). Not backend or network latency.
- `recovery-rehearsal.mjs`: a synthetic backup-and-restore rehearsal in throwaway containers with no network (see
  `docs/portfolio-notes.md`). Tests: `node --test load/recovery-rehearsal.test.mjs`.
