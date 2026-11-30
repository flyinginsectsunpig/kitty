# Kitty end-to-end tests (Playwright)

Six journeys, each played by two people on two phones (separate browser contexts), against the real Compose
stack: join by invite, split and settle, the live table, changing an expense, "Who pays?", and Kitty Wrapped. Design:
`docs/superpowers/specs/2026-11-29-kitty-phase5d-e2e-design.md`.

**Everything in one command** (builds the images, starts the stack, runs the journeys, stops the stack):

```bash
pnpm e2e
```

**Step by step** (keep the stack up while you work on tests):

```bash
deploy/compose/e2e-up.sh                          # E2E_SKIP_BUILD=1 reuses the images
pnpm --filter e2e exec playwright install chromium  # once
pnpm --filter e2e e2e                             # or: pnpm --filter e2e e2e --headed tests/join.spec.ts
deploy/compose/e2e-down.sh
```

Needs Docker, ports 80, 443 and 127.0.0.1:8180 free, and Node 24. The stack is `http://kitty.localhost`
(deploy/compose/RUNBOOK.md, "E2E stack"). Each test creates its own Keycloak users (`e2e-<random>@kitty.test`), so
tests never share state.

In CI (`.github/workflows/e2e.yml`) a test that only passes on its retry still fails the run, and the trace of the
failed attempt is uploaded.

The script is `e2e`, not `test`, on purpose: web's CI runs `pnpm -r test` without a stack.
