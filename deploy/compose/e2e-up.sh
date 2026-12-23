#!/usr/bin/env bash
# Starts the E2E stack (phase 5d): local images with a test-only document renderer, over plain HTTP at
# http://kitty.localhost, as Compose project kitty-e2e. Run from anywhere; stop it with e2e-down.sh.
#   E2E_SKIP_BUILD=1  reuse the local/kitty-*:e2e images already built
set -euo pipefail
cd "$(dirname "$0")"
repo="$(cd ../.. && pwd)"
compose=(docker compose -p kitty-e2e -f docker-compose.yml -f e2e.override.yml --env-file e2e.env)

# Secrets: new random values the first time, kept for later runs (git-ignored).
if [ ! -f e2e.env ]; then
  r() { openssl rand -hex 16; }
  {
    echo "KITTY_HOST=kitty.localhost"
    echo "KITTY_IMAGE_PREFIX=local/"
    echo "KITTY_TAG=e2e"
    echo "KITTY_VERIFY_EMAIL=false"
    echo "POSTGRES_PASSWORD=$(r)"
    echo "KEYCLOAK_ADMIN_PASSWORD=$(r)"
    echo "AUTH_SECRET=$(openssl rand -base64 32)"
    echo "KITTY_WEB_CLIENT_SECRET=$(r)"
    echo "PULSE_CLIENT_SECRET=$(r)"
    echo "KITTY_MCP_CLIENT_SECRET=$(r)"
    echo "AI_DB_PASSWORD=$(r)"
    echo "PULSE_DB_PASSWORD=$(r)"
    echo "BLOB_ACCOUNT_KEY=$(openssl rand -base64 32)"
    # Mail goes nowhere: a local port nothing listens on (pulse and Keycloak fail fast and carry on).
    echo "SMTP_HOST=127.0.0.1"
    echo "SMTP_PORT=2525"
    echo "SMTP_SSL=false"
    echo "SMTP_FROM=kitty@kitty.localhost"
    echo "SMTP_PASSWORD=$(r)"
    # Read by the Playwright tests (e2e/playwright.config.ts).
    echo "E2E_BASE_URL=http://kitty.localhost"
    echo "E2E_KEYCLOAK_ADMIN_URL=http://127.0.0.1:8180/auth"
  } > e2e.env
fi

if [ "${E2E_SKIP_BUILD:-}" != "1" ]; then
  # Only what the journeys need: ai isn't started (nothing the stack starts depends on it).
  for svc in ledger web pulse; do
    case "$svc" in web) file=apps/web/Dockerfile ;; *) file="services/$svc/Dockerfile" ;; esac
    docker build -q -t "local/kitty-$svc:e2e" -f "$repo/$file" "$repo" > /dev/null
    echo "built local/kitty-$svc:e2e"
  done
fi

docker build -q -t local/kitty-ledger:e2e-renderer -f Dockerfile.e2e-ledger "$repo" > /dev/null

# clamav (e2e.override.yml only) isn't anything's dependency: it runs inside the ledger's network namespace.
"${compose[@]}" up -d caddy clamav

# Ready means each piece answers for real, not just that its container started.
wait_for() { # name, url, pattern the response must contain (or status codes after "status:")
  local name="$1" url="$2" want="$3" deadline=$((SECONDS + ${E2E_WAIT_SECONDS:-300}))
  until body="$(curl -s --max-time 5 --resolve kitty.localhost:80:127.0.0.1 -w '\nstatus:%{http_code}' "$url")" \
      && printf '%s' "$body" | grep -Eq "$want"; do
    if [ "$SECONDS" -ge "$deadline" ]; then
      echo "E2E stack: $name never became ready ($url)" >&2
      "${compose[@]}" ps >&2
      "${compose[@]}" logs --tail 40 >&2
      exit 1
    fi
    sleep 3
  done
  echo "ready: $name"
}
wait_for keycloak "http://kitty.localhost/auth/realms/kitty/.well-known/openid-configuration" \
  '"issuer":"http://kitty.localhost/auth/realms/kitty"'
wait_for ledger "http://kitty.localhost/api/health" 'status:200'
wait_for web "http://kitty.localhost/" 'status:(200|307)'

# The document scanner answers PONG on the ledger's loopback once its signatures are loaded. A first start may download them
# (a few hundred MB), so it gets its own, longer limit; a container that has stopped fails at once.
deadline=$((SECONDS + ${E2E_SCANNER_WAIT_SECONDS:-600}))
until "${compose[@]}" exec -T clamav sh -c 'echo PING | nc -w 5 127.0.0.1 3310' 2>/dev/null | grep -q PONG; do
  if [ "$SECONDS" -ge "$deadline" ] || [ -z "$("${compose[@]}" ps -q --status running clamav)" ]; then
    echo "E2E stack: the document scanner (clamav) never became ready on the ledger's 127.0.0.1:3310" >&2
    "${compose[@]}" ps >&2
    "${compose[@]}" logs --tail 40 clamav >&2
    exit 1
  fi
  sleep 5
done
echo "ready: clamav"
echo "E2E stack ready at http://kitty.localhost"
