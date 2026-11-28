#!/usr/bin/env bash
# Stops the E2E stack and deletes its data (project kitty-e2e only: never the "kitty" stack or its volumes).
set -euo pipefail
cd "$(dirname "$0")"
[ -f e2e.env ] || { echo "no e2e.env: the E2E stack was never started here"; exit 0; }
docker compose -p kitty-e2e -f docker-compose.yml -f e2e.override.yml --env-file e2e.env down -v --remove-orphans
