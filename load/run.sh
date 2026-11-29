#!/usr/bin/env bash
# `pnpm load`: the k6 load test (phase 5e) against the E2E stack. Brings the stack up (deploy/compose/e2e-up.sh), runs
# k6 from the pinned grafana/k6 image on the stack's own Docker network, and always takes the stack down again.
#   LOAD_PROFILE=smoke pnpm load    4 people for 20 s (while working on the script); default: the full 50-person run
#   E2E_SKIP_BUILD=1 pnpm load      reuse the local/kitty-*:e2e images
# Extra arguments go to `k6 run`. Results: load/out/summary.json. See load/README.md.
set -uo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
version="$(tr -d '[:space:]' < "$repo/load/K6_VERSION")"

trap 'bash "$repo/deploy/compose/e2e-down.sh"' EXIT
bash "$repo/deploy/compose/e2e-up.sh" || exit 1

# The Keycloak admin password comes from the stack's generated env file, passed by name (never on the command line).
KEYCLOAK_ADMIN_PASSWORD="$(sed -n 's/^KEYCLOAK_ADMIN_PASSWORD=//p' "$repo/deploy/compose/e2e.env")"
export KEYCLOAK_ADMIN_PASSWORD

mkdir -p "$repo/load/out"
load_dir="$(cd "$repo/load" && (pwd -W 2>/dev/null || pwd))" # a Windows path under Git Bash, for Docker
# k6 sits on the stack's network: kitty.localhost resolves to Caddy there, and Keycloak's admin API to keycloak:8080.
MSYS_NO_PATHCONV=1 docker run --rm --network kitty-e2e_default \
  -v "$load_dir:/load" \
  -e BASE_URL=http://kitty.localhost \
  -e KEYCLOAK_ADMIN_URL=http://keycloak:8080/auth \
  -e KEYCLOAK_ADMIN_PASSWORD \
  -e LOAD_PROFILE="${LOAD_PROFILE:-full}" \
  "grafana/k6:${version#v}" run --summary-export /load/out/summary.json "$@" /load/kitty.js
