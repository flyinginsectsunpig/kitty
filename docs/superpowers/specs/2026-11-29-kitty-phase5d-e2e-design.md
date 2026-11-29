# Kitty Phase 5d: Playwright end-to-end tests (design)

Approved by the owner 2026-11-29, who left the details to the builder ("continue", twice).
Parent: `2026-11-15-kitty-design.md` §CI/CD ("Playwright E2E against a Compose stack on PRs touching web/ledger");
phase split in `2026-11-27-kitty-phase5a-k3s-design.md` §1 (5c Trivy + CodeQL, **5d Playwright E2E**, 5e k6).

## Why

E2E testing is one of the skills Kitty exists to show (parent §1). More importantly, nothing today proves that a
person can actually use Kitty in a browser:
- web's 40 Vitest tests and the ledger's integration tests each stop at their own boundary;
- the k3d run (`deploy/tests/k3d-e2e.sh`) proves the plumbing (health, routing, sign-in endpoints), but no test
  clicks through the app.

A change that breaks the money path (wrong balances after a split, a table bill that never confirms, an invite that
doesn't join) would reach friends before the owner noticed.

## Goals

Four journeys, each played by **two people in two separate browser contexts** (Thandi and Sipho), at phone size in
Chromium:

1. **Join.** Thandi signs in through Keycloak, creates a group and copies its invite link. Sipho signs in, opens the
   link and joins. Both see both members.
2. **Split and settle.** Thandi adds an expense: R300.00 "Dinner", paid by Thandi, split equally between both. Both
   see Sipho owing Thandi R150.00. Sipho records paying Thandi R150.00 on the settle page. Both see the group
   settled.
3. **Live table.**
   - Thandi starts a table bill with items: Burger R120.00, Salad R80.00 and Chips R40.00, plus a tip.
   - Both phones have the table open. Sipho claims Salad, and Thandi's screen shows his claim **without a reload**;
     Thandi claims Burger, and Sipho's shows it.
   - Chips stays unclaimed (shared).
   - Thandi confirms. The bill becomes an itemized expense whose shares match the table preview (proportional
     tip), and both see the resulting balance.
4. **Change an expense.** Editing a split expense's amount updates the balance on both views; deleting it removes
   the debt.

Exact amounts above are the builder's to adjust to the app's real forms. What must hold: each journey checks
**money values both people see**, not just that a page loaded.

They run in CI on pull requests that touch the web app, the ledger, the shared packages, the contracts, the Compose
stack, the Keycloak realm, or the tests themselves. A failure uploads Playwright's trace and screenshots.

Locally, one command brings up the stack, runs the tests and tears the stack down (parent goal: "a fresh clone runs
end-to-end locally with one command").

## Non-goals

- AI flows: receipt scanning, typed sentences and Ask Kitty. They need the model; the evals (phase 4e) and ai's own
  tests cover them. A fake model for E2E would put test-only paths into the ai service.
- Push notifications, email, recurring schedules (pulse's tests cover them), and the Android app.
- Other browsers (Firefox, WebKit), desktop layout, visual regression or screenshot diffs.
- Running against production or the k3s cluster.

## Anti-goals

- **Flaky tests.** A suite people learn to re-run until green protects nothing:
  - no fixed sleeps, only Playwright's auto-waiting and web-first assertions;
  - every test creates its own users and group, so tests never share state and can run in parallel;
  - at most one retry in CI. A test that needs the retry shows as "flaky" in the report, not as a pass.
- **Test-only code paths in the services.** Additions are limited to stable selectors (accessible names first,
  `data-testid` only where a role or label can't identify the element) and Compose configuration.
- **Personal or real secrets in the repo.** All credentials for the E2E stack are generated per run (CI) or
  locally. The `kitty.test` dev accounts aren't reused; tests create their own users with random emails.

## Approaches considered

1. **The Compose stack, in CI and locally (chosen).** These are the real production images, behind Caddy, with
   Keycloak and the realm. This is what the parent design named, and the stack already supports a local trial under
   `kitty.localhost`.
2. **Against the k3d cluster** in `deploy.yml`. It would reuse the cluster, but that job only runs on deploy changes,
   already takes about 15 minutes, and k3d isn't a one-command local setup. Rejected.
3. **Against Aspire.** It's the developer setup, with different images, ports and identity, not what ships.
   Rejected.

## Decided

- **Tool:** `@playwright/test` (new dependency, approved by the owner) in a new pnpm workspace package `e2e/` at the
  repo root (`pnpm-workspace.yaml` gains it). One Playwright project: Chromium with a phone viewport and touch
  (Playwright's `devices["Pixel 7"]` or equivalent). Two-person journeys use two browser contexts in one test.
- **Users:** created per test through Keycloak's admin REST API (the compose stack publishes it on
  `127.0.0.1:8180`), with the realm's required actions cleared and email already verified, so no email is needed.
  The admin password is generated per run. Emails are random per test (`e2e-<random>@kitty.test`).
- **Sign-in:** through the real Keycloak login page, as a person would. Saving and reusing signed-in state is a
  speed-up the builder may add, but every journey's first sign-in goes through the page.
- **Stack:** `deploy/compose/docker-compose.yml` plus an E2E override file and env, both in the repo, holding no
  secrets. Secrets come from a generated `.env` (git-ignored). Images are built locally from the repo for the runner's
  platform, never pulled from GHCR, so the PR's own code is under test. Only the services the four journeys need are
  started.
- **CI:** a new workflow `.github/workflows/e2e.yml`.
  - It runs on `pull_request` with the path filter above, plus `workflow_dispatch`.
  - It builds the images, brings the stack up, waits until it's healthy, installs Chromium (`playwright install
    --with-deps chromium`) and runs the suite.
  - On failure it uploads the HTML report and traces (`trace: "on-first-retry"`, screenshots on failure), and dumps
    the Compose logs to the job log.
  - It tears down always. Actions are pinned by SHA and permissions are `contents: read`, like the rest of the repo.
- **The four journeys** are each their own spec file under `e2e/tests/`.

## The one real technical risk (left to the builder, with a preference)

In production every container reaches Keycloak at the same `https://<host>/auth/realms/kitty` issuer the browser
uses. Caddy terminates TLS, and the network alias points the host name at Caddy.

With a local name such as `kitty.localhost`, Caddy serves a certificate from its own internal CA. The browser can be
told to ignore it (`ignoreHTTPSErrors`), but the **web** (Node, Auth.js) and **ledger** (.NET, JWT validation)
containers would reject it when fetching Keycloak's metadata and keys.

**Preferred:** run the E2E stack over **plain HTTP** on `kitty.localhost` through the override:
- Caddy serves `http://`;
- Keycloak's hostname, Auth.js's `AUTH_URL` and issuer, the ledger's authority (with HTTPS-only metadata turned off
  where the ledger requires it), `LEDGER_PUBLIC_URL` and the realm's public URL all use `http://kitty.localhost`.

Browsers treat `*.localhost` as a secure context, so secure-context features still work. TLS isn't what these tests
cover; the k3d run and production do.

**Acceptable alternative:** keep HTTPS and make the web and ledger containers trust Caddy's root certificate in the
E2E stack only (for example `NODE_EXTRA_CA_CERTS`, and the .NET equivalent).

Either way: no change to production behaviour, and any service setting that's needed is an existing configuration
value, not a new test-only code path.

## Settled after the builder check

- **A flaky test turns CI red** (`failOnFlakyTests: true`). The one retry exists only to capture a trace. *My call,
  from the "no flaky tests" anti-goal:* a flake that goes green builds up unnoticed, which is exactly the suite
  people learn to ignore.
- **Not a required check.** `main` has no branch protection or rulesets (checked 2026-11-29), so `e2e.yml`'s plain
  `paths:` filter is right. If the owner later makes checks required, this workflow needs an always-reporting gate
  job.
- **Plain HTTP needs no new service setting.**
  - The ledger already turns off HTTPS-only metadata for an `http` authority (`Infrastructure/Auth/AuthSetup.cs`).
  - Auth.js (`@auth/core` 0.41.3) already allows insecure requests to an `http` issuer.
  - The realm's `sslRequired: external` accepts requests from Docker's private addresses.
- **Its own Compose project name.** The base file says `name: kitty`, the same name the owner's local trial uses.
  The E2E stack must use its own project name, so that `down -v` can never delete the owner's volumes.
- **The `e2e` package's script isn't called `test`.** `web.yml` runs `pnpm -r test` and `pnpm -r typecheck`
  across the workspace; a `test` script would make the web CI run Playwright with no stack. Use a different script
  name. Typecheck is fine.
- **Services.** The ledger's `depends_on` brings in pulse, Redpanda and Azurite. Either start them (simplest) or
  reset the dependencies in the override; the builder decides. "Only what the journeys need" means no ai unless
  something depends on it.
- **Users' names** come from the token's `name` claim, so users created through the admin API set firstName and
  lastName.

## Left to the builder

- The exact Compose override, the list of services started, the health waits, and how the ledger is told its
  authority is HTTP (if it needs a new configuration value, it must default to today's behaviour).
- Selectors, and any `data-testid`s that are genuinely needed (each one added to the component, not
  test-specific logic).
- The local one-command entry point (a script or a `pnpm` script) and its README lines.
- Whether the journeys share signed-in state, and the CI timeout (aim for well under 20 minutes per run).
- What to do if a journey reveals a real bug: fix it in its own commit, with a test, as part of this phase.
