# Kitty end-to-end tests (Playwright)

Journeys played by two people on two phones (separate browser contexts), against the real Compose stack. Design:
`docs/superpowers/specs/2026-11-29-kitty-phase5d-e2e-design.md`.

| Spec | What it proves |
| --- | --- |
| `join.spec.ts` | Joining a group by invite link. |
| `split-and-settle.spec.ts` | An equal split, then Mark as paid squares both phones and shows in Paid; a payment deleted by mistake (after Esc keeps it once) brings the debt back. |
| `live-table.spec.ts` | Dinner: items claimed live across phones, a tip shared in proportion, Confirm and split makes one expense; both phones show the same expense and who owes whom. |
| `change-expense.spec.ts` | Editing and deleting an expense. |
| `roulette.spec.ts`, `wrapped.spec.ts`, `sign-in*.spec.ts` | "Who pays?", Kitty Wrapped, signing in. |
| `plan-journeys.spec.ts` | The plans as they're started today, from a group's Plans tab with Kitty's cards: a trip pot (money in from both phones, its holder spends from it, nobody owes); a household's monthly estimated bill (claimed, paid from household money, split by shares and as one's own, its total confirmed, closed); a shared grocery list (adds and ticks reach the other phone, Done shopping counted against a linked budget). |
| `planning.spec.ts` | The plan board from before (Plans, then Plan board): bills paid in parts, a budget's overrun, an invoice attached and downloaded. |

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

In CI (`.github/workflows/e2e.yml`) a test that only passes on its retry still fails the run, and the trace of the
failed attempt is uploaded.

The script is `e2e`, not `test`, on purpose: web's CI runs `pnpm -r test` without a stack.

## Not covered end to end

Covered by web's unit tests only, or not yet at all: pledges and a pot's ask of each person; a bill's claim released, or
released by the coordinator; a shop recorded as the household shopper's own; settling in another currency; a guest's
view of the live table once the host confirms; anything that went without an answer and is sent again (the network
can't be cut reliably against Compose). `change-expense.spec.ts` still uses `expectBalance`, which reads per-member
"owes"/"gets back" lines the group page no longer shows: it needs moving to `expectHero`.
