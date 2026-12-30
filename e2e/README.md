# Kitty end-to-end tests (Playwright)

Journeys played by two people on two phones (separate browser contexts), against the real Compose stack. Design:
`docs/superpowers/specs/2026-11-29-kitty-phase5d-e2e-design.md`.

| Spec | What it proves |
| --- | --- |
| `join.spec.ts` | Joining a group by invite link. |
| `split-and-settle.spec.ts` | An equal split, then Mark as paid squares both phones and shows in Paid; a payment deleted by mistake (after Esc keeps it once) brings the debt back. |
| `live-table.spec.ts` | Dinner: items claimed live across phones, a tip shared in proportion. The host locks the bill and checks the split before Confirm and split shows; unlocked for a late claim, it's checked again, and exactly that split becomes one expense. Both phones show the same expense and who owes whom. With the bill open on two of the host's screens, a split that changed on one is refused on the other, and nothing is saved until the new one is checked. |
| `change-expense.spec.ts` | Editing and deleting an expense. |
| `roulette.spec.ts`, `wrapped.spec.ts`, `sign-in*.spec.ts` | "Who pays?", Kitty Wrapped, signing in. |
| `plan-journeys.spec.ts` | The plans as they're started today, from a group's Plans tab with Kitty's cards: a trip pot (money in from both phones, its holder spends from it, nobody owes); a household's monthly estimated bill (claimed, paid from household money, split by shares and as one's own, its total confirmed, closed); a shared grocery list (adds and ticks reach the other phone, Done shopping counted against a linked budget). |
| `planning.spec.ts` | The plan board from before (Plans, then Plan board): bills paid in parts, a budget's overrun; an invoice attached through the real scanner, downloaded as the cleaned JPEG, and kept private (the other member sees no file, can't attach, and gets `404` asking for it by id). |

Every journey ends on who owes whom, read from each phone's group page (`expectHero`), so a plan or payment that
quietly creates or drops debt fails. Plan steps go through the review and its confirm button, as a person does; choices
and ticks are made by keyboard (focus, then Space or an arrow key).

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
tests never share state. The plan journeys are marked slow (triple the 60 s timeout): the grocery list waits on an open
list's own 15 s refresh to show the other phone's changes, with no reload.

**Attached documents.** The stack runs the released ledger image (`local/kitty-ledger:e2e`, built from
`services/ledger/Dockerfile`), which includes the renderer: Python, Pillow and Poppler, run as the ledger's non-root
user. It also runs `docker-compose.yml`'s own scanner, so there's no test-only scanner or renderer. The ledger scans
every upload with clamd on its own loopback, `127.0.0.1:3310`, with no fallback (services/ledger/README.md, "Document
scanner"). The `clamav` service shares the ledger's network namespace (through `ledger-net`) and binds clamd to
`127.0.0.1` only. It has no published port, and nothing else on the network reaches it. `e2e.override.yml` only turns
off its freshclam daemon, so signatures never reload mid-run.

`e2e-up.sh` ends with `deploy/compose/check-documents.sh --e2e`, which runs inside the ledger container. It waits for
clamd to answer on that loopback, then checks the scanner (the EICAR test file is found, a clean file passes, nothing
else is listening) and the renderer (a JPEG and a PDF are rebuilt, other bytes refused). The first start downloads the
signatures, a few hundred MB, so it needs internet and about 1.5 GB of memory, and can take minutes.
`E2E_SCANNER_WAIT_SECONDS` (default 600) limits that wait. A scanner that stops or never answers fails `e2e-up.sh` and
prints its logs. `e2e-down.sh` removes it with the rest, including its disposable signatures. Without the scanner,
every upload gets `503` ("File checks are unavailable right now…").

The browser reads and writes documents through the web's session bridge, `/web-api/groups/…/documents/…`, which sends
the signed-in person's token to the ledger from the server. `/api/*` goes straight to the ledger (Caddy and the ingress)
and only takes the mobile app's bearer token, so a browser call there gets `401`.

In CI (`.github/workflows/e2e.yml`) a test that only passes on its retry still fails the run, and the trace of the
failed attempt is uploaded.

The script is `e2e`, not `test`, on purpose: web's CI runs `pnpm -r test` without a stack.

## Not covered end to end

Covered by web's unit tests only, or not yet at all: pledges and a pot's ask of each person; a bill's claim released, or
released by the coordinator; a shop recorded as the household shopper's own; settling in another currency; a guest's
view of the live table once the host confirms; anything that went without an answer and is sent again (the network
can't be cut reliably against Compose). `change-expense.spec.ts` still uses `expectBalance`, which reads per-member
"owes"/"gets back" lines the group page no longer shows: it needs moving to `expectHero`.
