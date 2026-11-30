# Kitty Phase 6b: "Who pays?" roulette (design)

Approved by the owner on 2026-11-30. The owner chose a **shared, recorded spin** (option B) over a toy on one phone,
and approved the design below, including the weighting.
Parent: `2026-11-15-kitty-design.md` §6 item 13 ("Fun: 'Who pays?' roulette (weighted optionally by who owes most)")
and §9 Phase 6.

## Why

When the bill arrives, someone has to pay it. A spin settles that quickly and with a laugh, but only if everyone
accepts the result. That's why the pick is made and saved on the server, and why everyone in the group can see it: a
spin someone can quietly redo on their own phone settles nothing. The optional weighting nudges the group towards even
by making whoever owes the most likelier to pay.

## Goals

- **A "Who pays?" button on the group page,** on web and on Android.
- **Who's in it:** every group member, ticked by default. The spinner unticks whoever isn't at the table. At least two
  people must be in it.
- **Two modes:**
  - **Equal:** everyone in it has the same chance.
  - **Weighted:** chances depend on how much each person owes the group. Each person has `1 + 9 × (their debt ÷ the
    biggest debt among those in it)` tickets.
    - Someone square or owed (debt 0) keeps 1 ticket, and the biggest debtor gets 10.
    - If nobody in it owes anything, weighted equals equal.
    - Debt is taken in the group's base currency: the group's converted total when it has one, otherwise the
      base-currency balance. Balances in other currencies with no rate are left out.
- **The chances are shown before spinning,** as percentages that sum to 100, rounded for display. They come from the
  same calculation the server uses (a preview from the server, or shared code).
- **The pick happens on the server, with a cryptographically secure random draw** weighted by tickets. The server saves
  the spin:
  - the people in it;
  - the mode;
  - each person's exact tickets and chance;
  - the winner;
  - who spun;
  - when.
- **The clients animate** a short wheel or spinner that lands on the result the server already chose. The animation
  never decides anything.
- **Everyone sees it** in the group's activity: *"Roulette (weighted): Sipho pays. Spun by Thandi"*. The entry's
  details show the chances that applied.
- **After a spin, an "Add the bill, paid by <winner>" button** opens the new-expense form with the winner as payer.
- **Writes follow the ledger's conventions:**
  - `Idempotency-Key`, so a double tap can't record two spins;
  - the per-user write rate limit;
  - membership checks: only members can spin, and only members can be in a spin.

## Non-goals

- Push or email notifications for spins (everyone is at the table).
- Spinning offline. On mobile the button shows "Needs a connection" when offline, as the offline queue does.
- Any money movement: a spin records no expense or settlement by itself.
- Re-spins, "best of three", or vetoes. Anyone can spin again, and every spin is in the activity for all to see.
- Guests of a live table (Phase 3 table sessions). Roulette is for group members.

## Anti-goals

- **A result someone can redo quietly:** picking or re-rolling on the client.
- **Chances shown that differ from the chances used.**
- **A spin that changes anyone's balance.**

## Approaches considered

1. **A ledger endpoint that picks and records a spin as its own activity entry (chosen).** Shared, fair, visible, and
   kept apart from money.
2. **Recording the spin as a special expense.** It would show up in money views and mix a game into the ledger.
   Rejected.
3. **The server picks but doesn't save.** Nobody else could see it, which loses the point of B. Rejected.
4. **A toy on the phone (option A).** The owner chose B.

## Decided

- **Ledger:** `POST /groups/{groupId}/spins`.
  - Body: `{ id, mode: "equal" | "weighted", memberIds: [...], expectedTickets: [{ memberId, tickets }] }` (the
    last field is explained below, under "Settled after the builder check").
  - Returns the saved spin: `{ id, mode, entries: [{ memberId, tickets, chance }], winnerMemberId, spunBy, createdAt }`.
  - It's recorded in the audit/activity log with entity type `spin`.
  - Spins are kept in their own table (a migration), or in the activity entry's snapshot alone. The builder picks the
    smaller design, as long as the activity shows the details and the API can return the spin.
- **A preview of chances:** `GET /groups/{groupId}/spins/preview?mode=…&memberIds=…`, or the same formula in
  `@kitty/core` from the balances the page already has. The builder picks one. Either way, a test proves the client's
  shown chances equal the server's.
- **Activity text:** `packages/core/src/activity.ts` learns `spin`, so web and mobile describe it the same way.
- **Web:** a "Who pays?" panel or dialog on the group page: tick people, pick a mode, see the chances, spin, see the
  result, "Add the bill".
- **Mobile:** the same, as a screen under the group. Offline it says "Needs a connection".
- **The contract:** the OpenAPI document is updated, and `pnpm` generates `@kitty/api-client` (the repo's existing
  contract-drift check guards it).

## Settled after the builder check

These are my calls. The owner can overrule any of them.

- **Tickets are whole numbers from 1 to 10, rounded to the nearest whole number** (halves round up), using integer
  arithmetic so the ledger and `@kitty/core` agree exactly:
  `tickets = 1 + (9 × debt + biggestDebt / 2) / biggestDebt` (integer division, amounts in minor units).
  - Why: "Sipho has 7 tickets" is easy to read; a plain `RandomNumberGenerator.GetInt32(totalTickets)` draw works
    (at most 10 × members); and `tickets` stays an integer in the contract.
  - What it costs: chances move a little from the exact formula (R37 of R100 gives 4 tickets, not 4.33). Weighting is
    a nudge, so this doesn't matter.
  - `chance` is `tickets ÷ total tickets`, worked out from those whole tickets.
- **A spin refuses stale chances.** The client sends back the tickets it showed (`expectedTickets`). If the server's
  tickets differ (someone added an expense or settled up in between), it answers **409 `chances_changed`** with the
  current chances, and records nothing. The client then shows the new chances and says
  "The chances changed. Check them and spin again."
  - Why: "chances shown that differ from the chances used" is an anti-goal. Accepting the new chances quietly would
    break it, rarely but exactly when it matters (someone settling up just before a spin).
  - What it costs: one request field, one error code, and one extra state on each app's spin screen.
  - In equal mode every person has 1 ticket, so this only refuses a spin whose list of people changed.
- **Placeholder members (no account yet) count as members.** They're ticked by default and can win, but can't spin,
  since they can't sign in.
- **The activity entry's snapshot carries display names** (winner, spinner, and each person with their tickets), so
  `describeActivity` can write *"Roulette (weighted): Sipho pays. Spun by Thandi"* without looking anything up. Both
  apps' activity lists learn this line's shape (today they print "{actor} {action} {description}"), with a short
  second line showing the chances, e.g. "Sipho 7 tickets (47%) · Thandi 4 (27%) · Lerato 4 (27%)".
- **Existing middleware already covers** the idempotency key (a duplicate `id` gets 409 `already_exists`) and the write
  rate limit, so nothing new is needed there.

## Left to the builder

- The random draw's exact method (for example `RandomNumberGenerator.GetInt32` over the total tickets), and tests that
  check its distribution statistically within a tolerance, with a fixed seed where the design allows.
- The look of the wheel or animation (short, calm, accessible: reduced-motion shows the result directly).
- Where exactly the button sits on each page, and the wording, in each app's existing style.
- Whether "Add the bill" passes the payer by URL parameter or by in-memory hand-over (mobile already does a hand-over
  for drafts).
