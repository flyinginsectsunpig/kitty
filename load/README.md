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
