#!/usr/bin/env bash
# `pnpm e2e`: brings the E2E stack up, runs the journeys, and always takes the stack down again. Extra arguments go
# to Playwright (for example `pnpm e2e --headed` or `pnpm e2e tests/join.spec.ts`).
set -uo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
bash "$repo/deploy/compose/e2e-up.sh" || { bash "$repo/deploy/compose/e2e-down.sh"; exit 1; }
pnpm --dir "$repo/e2e" exec playwright test "$@"
status=$?
bash "$repo/deploy/compose/e2e-down.sh"
exit $status
