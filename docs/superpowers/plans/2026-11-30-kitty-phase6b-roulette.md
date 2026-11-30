# Kitty Phase 6b "Who pays?" roulette: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "Who pays?" spin on web and Android. The ledger picks the winner with a secure random draw (weighted by debt if asked), records it in the group's activity, and offers "Add the bill, paid by <winner>".

**Architecture:**
- A pure `SpinOdds` in the ledger's domain works out the tickets and does the draw.
- `SpinEndpoints` serves a preview (`GET /spins/preview`) and the spin (`POST /spins`).
- The spin is stored only as its audit entry (entity type `spin`), so there's no migration.
- Clients only show the chances the server sent, so there is no second formula to drift.
- `@kitty/core` holds the shared wording: the activity line, the percentages, and the error text.
- Web gets a client component behind server actions. Mobile gets a new screen.

**Tech Stack:**
- .NET minimal APIs, EF Core, xUnit (unit + integration)
- openapi-typescript
- vitest (`@kitty/core`)
- Next.js server actions, Playwright e2e
- Expo Router, jest-expo + Testing Library

**Spec:** `docs/superpowers/specs/2026-11-30-kitty-phase6b-roulette-design.md`

## Global Constraints

- Tickets: `tickets = 1 + (9 × debt + biggestDebt / 2) / biggestDebt`, integer division, amounts in minor units. Debt 0 (square or owed) → 1 ticket, biggest debtor → 10, nobody owing → all 1. Equal mode → all 1.
- Debt = `max(0, -net)` from the group's base-currency nets via `BalanceRows.Converted(groupCurrency)`. Foreign rows with no rate are left out; that's the existing behaviour of `ConvertedBalances`.
- `chance = tickets ÷ total tickets`. Percentages for display sum to 100 (largest remainder).
- The draw is `RandomNumberGenerator.GetInt32(totalTickets)` walked over the entries in `MemberOrder.Sort` order.
- At least two people in a spin. Every one of them must be a member of the group; placeholders count.
- Errors:
  - Stale tickets → 409 `chances_changed`, nothing recorded. The copy is exactly "The chances changed. Check them and spin again."
  - A duplicate spin id → 409 `already_exists`.
  - Writes need `Idempotency-Key`. The middleware already enforces this.
- Activity text, exactly: `Roulette (weighted): Sipho pays. Spun by Thandi` / `Roulette (equal): …`.
- Offline on mobile: the "Who pays?" button is disabled, and the existing "Needs a connection" line shows.
- Reduced motion shows the result straight away.
- No new dependencies. Conventional commits with no attribution lines. Never commit `apps/web/next-env.d.ts`.

## Review Focus

1. **A member is in the preview but leaves or is removed before the spin.** The POST answers 400 `member_not_in_group`. Both apps show the error text and reload the members, rather than getting stuck. (Task 4 web, Task 5 mobile: error test.)
2. **A double tap on Spin.** The same `Idempotency-Key` replays one spin, and the activity has exactly one entry. (Task 2: `Replaying_the_same_key_records_one_spin`.)
3. **A foreign-currency expense with no rate.** It doesn't change anyone's tickets in weighted mode. (Task 2: `Weighted_ignores_a_foreign_expense_with_no_rate`.)
4. **A placeholder (no account) wins.** The activity line and the "Add the bill" link work with their name and member id. (Task 2: winner can be a placeholder; Task 5: the test uses `SAM`, a placeholder.)
5. **Chances changed between preview and spin.** The client re-fetches the preview, shows the new chances with the message, and lets the person spin again with a new key. (Task 4, Task 5.)

## Ruling made while planning

- The spec says the 409 `chances_changed` carries "the current chances". Instead, the client re-fetches the preview after a 409.
  - Why: the person sees exactly the same thing, without an untyped extension on a problem response.
  - What it costs if wrong: one extra GET.

---

### Task 1: Ticket formula and draw (ledger domain)

**Files:**
- Create: `services/ledger/src/Kitty.Ledger/Domain/Roulette/SpinOdds.cs`
- Test: `services/ledger/tests/Kitty.Ledger.UnitTests/SpinOddsTests.cs`

**Interfaces:**
- Produces:
  - `public enum SpinMode { Equal, Weighted }`
  - `public sealed record SpinOdd(Guid MemberId, int Tickets, double Chance)`
  - `public static class SpinOdds`:
    - `IReadOnlyList<SpinOdd> Compute(SpinMode mode, IReadOnlyList<Guid> memberIds, IReadOnlyDictionary<Guid, long> nets)`: entries in the order given; missing nets count as 0.
    - `Guid Draw(IReadOnlyList<SpinOdd> odds, Func<int, int> next)`: `next(total)` returns a value in `[0,total)`. The winner is the entry whose cumulative range holds it.
  - `Chance` is `Math.Round((double)tickets / total, 4)`.

- [ ] **Step 1: Write the failing tests** in `SpinOddsTests.cs`, with members `a, b, c`:
  - `Equal_gives_everyone_one_ticket`: nets `{a:-500, b:+500}`, Equal → tickets `[1,1]`, chances `[0.5,0.5]`.
  - `Weighted_biggest_debtor_gets_ten_and_owed_gets_one`: nets `{a:-10000, b:-3700, c:+13700}` → `[10, 4, 1]` (R37 of R100 gives 4).
  - `Weighted_halves_round_up`: nets `{a:-100, b:-50}` → `[10, 6]`.
  - `Weighted_with_nobody_owing_is_equal`: nets `{a:0, b:+100, c:-0}` (and an empty dictionary) → all 1.
  - `Missing_net_counts_as_square`: nets `{a:-100}`, members `a,b` → `[10, 1]`.
  - `Draw_walks_cumulative_tickets`: odds `[a:10, b:4, c:1]`. `next` returning 0 → a, 9 → a, 10 → b, 13 → b, 14 → c. `next` is called with 15.
  - `Draw_with_secure_random_matches_the_chances`: odds `[a:10, b:1]`, 20000 draws with `RandomNumberGenerator.GetInt32`. a's share is within `10/11 ± 0.02`.
  - `Weighted_debt_at_the_largest_amount_does_not_overflow`: nets `{a:-10_000_000_000, b:-1}` → `[10, 1]`.

- [ ] **Step 2: Run, expect failure**
  Run: `dotnet test services/ledger/tests/Kitty.Ledger.UnitTests --filter SpinOddsTests`
  Expected: build error, because `SpinOdds` doesn't exist.

- [ ] **Step 3: Implement `SpinOdds`.** Use `long` arithmetic: 9 × 10¹⁰ fits easily.

- [ ] **Step 4: Run, expect pass** (same command). Expected: 8 passed.

- [ ] **Step 5: Commit** `feat(ledger): roulette ticket formula and draw`

### Task 2: Spin endpoints, contract and client types

**Files:**
- Create: `services/ledger/src/Kitty.Ledger/Features/Roulette/SpinEndpoints.cs`
- Modify:
  - `services/ledger/src/Kitty.Ledger/Program.cs`: add `group.MapSpins();` after `group.MapActivity();`
  - `services/ledger/src/Kitty.Ledger/Infrastructure/Errors/ApiError.cs`: add `ErrorCodes.ChancesChanged = "chances_changed"`
  - `services/ledger/openapi/ledger.json`: regenerated
  - `packages/api-client/src/schema.d.ts`: regenerated
  - `packages/api-client/src/index.ts`: export `SpinDto`, `SpinPreviewDto`, `SpinWriteDto`, `SpinEntryDto`
- Test: `services/ledger/tests/Kitty.Ledger.IntegrationTests/SpinTests.cs`

**Interfaces:**
- Consumes: `SpinOdds.Compute` and `SpinOdds.Draw` (Task 1); `BalanceQueries.LoadAsync(...).Converted(groupCurrency)`; `ExpenseEndpoints.GroupCurrencyAsync`; `MemberOrder.Sort`; `GroupMemberFilter.CallerMember`; `AuditWriter.Record`.
- Produces (JSON is camelCase):
  - `SpinEndpoints.EntityType = "spin"`
  - `SpinTicketsDto(Guid MemberId, int Tickets)`
  - `SpinWriteDto(Guid Id, string Mode, IReadOnlyList<Guid> MemberIds, IReadOnlyList<SpinTicketsDto> ExpectedTickets)`
  - `SpinEntryDto(Guid MemberId, string DisplayName, int Tickets, double Chance)`
  - `SpinPreviewDto(string Mode, IReadOnlyList<SpinEntryDto> Entries)`
  - `SpinDto(Guid Id, string Mode, IReadOnlyList<SpinEntryDto> Entries, Guid WinnerMemberId, string WinnerDisplayName, Guid SpunByMemberId, string SpunByDisplayName, DateTimeOffset CreatedAt)`
    - It's also the audit `after` snapshot, so activity can name everyone.
  - `GET /groups/{groupId}/spins/preview?mode=weighted&memberIds=…&memberIds=…` → 200 `SpinPreviewDto` (operation name `PreviewSpin`)
  - `POST /groups/{groupId}/spins` → 201 `SpinDto` (operation name `CreateSpin`)
  - `mode` is `"equal"` or `"weighted"`.
  - Members are de-duplicated and then put in `MemberOrder.Sort` order.
  - Checks run in this order:
    1. id non-empty
    2. mode valid
    3. ≥2 people
    4. all in the group (`member_not_in_group`)
    5. `ExpectedTickets` not null (validation)
    6. duplicate id: an audit row with `EntityType == "spin" && EntityId == id` → 409 `already_exists`
    7. expected tickets equal the computed tickets as a set of (member, tickets), otherwise 409 `chances_changed`

- [ ] **Step 1: Write the failing integration tests** in `SpinTests.cs`.
  - Setup: the owner `me` plus placeholders `gran` and `sam`, set up like `BalanceTests.GroupAsync`. Add `owner.AddEqualAsync(g, 900, me, [me, gran, sam])`, then `AddEqualAsync(g, 300, gran, [gran, sam])`. This gives nets: me +600, gran −150, sam −450.
  - `Weighted_preview_gives_tickets_by_debt`: preview weighted for all three → me 1, gran 4, sam 10. Chances sum to 1 ± 0.001. Display names are "Owner", "Gran" and "Sam".
  - `Equal_preview_gives_one_each`.
  - `Spin_records_one_activity_entry_and_picks_someone_in_it`: POST with the preview's tickets → 201.
    - `winnerMemberId` ∈ {me, gran, sam}, `spunByMemberId == me`.
    - `/activity` has exactly one `spin` entry, whose `after.winnerDisplayName` matches.
  - `Stale_tickets_are_refused_and_nothing_is_recorded`: take the preview, then add an expense that changes the nets, then POST the old tickets → 409 with `code == "chances_changed"`. There's no `spin` entry in activity.
  - `Spin_needs_two_people`: one member → 400 `validation_failed`.
  - `Spin_with_someone_outside_the_group_is_refused`: a random Guid → 400 `member_not_in_group`.
  - `Same_spin_id_with_a_new_key_conflicts`: → 409 `already_exists`.
  - `Replaying_the_same_key_records_one_spin`: two POSTs with the same key and body → both 201 with the same `winnerMemberId`, and one activity entry.
  - `Weighted_ignores_a_foreign_expense_with_no_rate`: add a USD expense whose rate lookup is missing, following the setup in `ExpenseFxTests`. Tickets are unchanged from the first test.
  - `Non_member_cannot_preview_or_spin`: another user → 404 on both.
  - `Bad_mode_is_a_validation_error`: `mode = "rigged"` → 400 `validation_failed`.

- [ ] **Step 2: Run, expect failure**
  Run: `dotnet test services/ledger/tests/Kitty.Ledger.IntegrationTests --filter SpinTests`
  Expected: the tests fail with 404 (no route).

- [ ] **Step 3: Implement `SpinEndpoints`** (`MapSpins`, tag `Roulette`, under the group's member-only route group) and the error code.
  - The draw calls `SpinOdds.Draw(odds, RandomNumberGenerator.GetInt32)`.
  - Record with `audit.Record(caller.User.Id, groupId, EntityType, body.Id, AuditActions.Created, null, dto)`, then `SaveChangesAsync`, then return `Results.Created($"/groups/{groupId}/spins/{id}", dto)`.

- [ ] **Step 4: Run, expect pass** (same command). Expected: 11 passed.

- [ ] **Step 5: Regenerate the contract and the client**
  Run:
  ```bash
  KITTY_UPDATE_OPENAPI=1 dotnet test services/ledger/tests/Kitty.Ledger.IntegrationTests --filter OpenApiTests
  corepack pnpm --filter @kitty/api-client generate
  ```
  Then add the four type exports to `index.ts`.
  Expected: `ledger.json` gains the two operations; `schema.d.ts` has `SpinDto`; `corepack pnpm --filter @kitty/api-client typecheck` passes.

- [ ] **Step 6: Full ledger suites** (`dotnet test services/ledger`). Expected: all pass, including `Committed_document_is_current`.

- [ ] **Step 7: Commit** `feat(ledger): who-pays spins with preview, recorded in activity`

### Task 3: Shared wording and the payer hand-over (`@kitty/core`)

**Files:**
- Create: `packages/core/src/roulette.ts`
- Modify:
  - `packages/core/src/index.ts`: export it
  - `packages/core/src/errors.ts`: `chances_changed`
  - `packages/core/src/expense-form.ts`: `newExpenseForm` option
- Test: `packages/core/test/roulette.test.ts`, `packages/core/test/expense-form.test.ts`

**Interfaces:**
- Consumes: `SpinDto` and `SpinEntryDto` from `@kitty/api-client` (Task 2).
- Produces:
  - `percentages(tickets: number[]): number[]`: whole percentages summing to 100, by largest remainder, with ties going to the earlier entry.
  - `spinActivity(snapshot: SpinDto, spunBy: string): { text: string; detail: string }`
  - `ticketsLabel(entry: SpinEntryDto, percent: number): string`, e.g. "Sipho 7 tickets (47%)"; "1 ticket" in the singular.
  - `newExpenseForm({ ..., payerId?: string })`: uses `payerId` only when it's one of `memberIds`, otherwise `meId`.
  - `errorMessage("chances_changed") === "The chances changed. Check them and spin again."`

- [ ] **Step 1: Write the failing tests**
  - `percentages([7,4,4])` → `[47,27,26]`; `[1,1,1]` → `[34,33,33]`; `[10,1]` → `[91,9]`; `[10,4,1]` → `[67,27,6]`.
  - `spinActivity` (weighted, winner Sipho, entries Sipho 7 / Thandi 4 / Lerato 4, spunBy "Thandi"):
    - `text === "Roulette (weighted): Sipho pays. Spun by Thandi"`
    - `detail === "Sipho 7 tickets (47%) · Thandi 4 tickets (27%) · Lerato 4 tickets (26%)"`
  - In equal mode, `text` starts "Roulette (equal):" and `detail === "In it: Sipho, Thandi, Lerato"`.
  - `newExpenseForm` with `payerId: "m2"` among `memberIds` → `payerId === "m2"`; with an unknown id → `meId`.
  - The `chances_changed` message is the exact text above.

- [ ] **Step 2: Run, expect failure:** `corepack pnpm --filter @kitty/core test`. The new tests should fail.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run, expect pass.** Also run `corepack pnpm --filter @kitty/core typecheck`.

- [ ] **Step 5: Commit** `feat(core): roulette wording, percentages and payer hand-over`

### Task 4: Web

**Files:**
- Create:
  - `apps/web/src/app/groups/[id]/roulette/page.tsx`: server component; loads the group and me, renders `<Roulette>`
  - `apps/web/src/app/groups/[id]/roulette/actions.ts`: `"use server"`
  - `apps/web/src/components/Roulette.tsx`: `"use client"`
  - `e2e/tests/roulette.spec.ts`
- Modify:
  - `apps/web/src/app/groups/[id]/page.tsx`: a "Who pays?" link (`btn-secondary`, full width, under the two action buttons) to `/groups/${id}/roulette`
  - `apps/web/src/app/groups/[id]/activity/page.tsx`: when `entityType === "spin"`, render `spinActivity(after, actorDisplayName).text` and the `detail` as a second `text-xs text-stone-500` line; other entries are unchanged
  - `apps/web/src/app/groups/[id]/expenses/new/page.tsx`: read `payer` from `searchParams` into `newExpenseForm({ ..., payerId: payer })`

**Interfaces:**
- Consumes: Tasks 2 and 3.
- Produces:
  - `previewSpin(groupId: string, mode: "equal" | "weighted", memberIds: string[]): Promise<{ preview: SpinPreviewDto } | { error: string }>`
  - `spin(groupId: string, body: SpinWriteDto, idempotencyKey: string): Promise<{ spin: SpinDto } | { error: string }>`
  - Errors come from `problemCode`.

Behaviour of `Roulette` (props `groupId`, `members: {id, displayName}[]`, with "You" for me):
- Everyone is ticked, and the mode defaults to Equal.
- Any change re-fetches the preview and shows each person's `ticketsLabel` with `percentages`.
- **Spin** is disabled with fewer than 2 ticked, or while loading.
- One idempotency key per attempt; a new key after a result or an error.
- After the result, a highlight steps through the names for about 2 s and stops on the winner. With `prefers-reduced-motion: reduce` it goes straight to the result.
- The result shows "<Name> pays." (or "You pay.") and a link "Add the bill, paid by <Name>" to `/groups/${id}/expenses/new?payer=<memberId>`.
- `chances_changed` shows `errorMessage` and re-fetches the preview. Any other error shows `<ErrorBanner>`.
- `member_not_in_group` also calls `router.refresh()`, so the member list reloads.

- [ ] **Step 1: Write the failing e2e test** `roulette.spec.ts`, using `groupWithTwo` and `addEqualExpense` from `e2e/support/group.ts`:
  - Thandi adds "Petrol" 200.00, so Sipho owes. She opens "Who pays?" and picks Weighted.
  - Sipho's line shows "10 tickets" and Thandi's "1 ticket".
  - She spins and `/ pays\.$/` appears.
  - On Sipho's page, `/groups/${groupId}/activity` shows `/^Roulette \(weighted\): .+ pays\. Spun by /`.
  - Thandi clicks the "Add the bill, paid by" link: the URL contains `payer=`, and the form's payer field shows the winner.

- [ ] **Step 2: Run, expect failure.** Run `e2e/run.sh tests/roulette.spec.ts` if Docker Compose is available locally (see `e2e/README.md`); otherwise it's proved by CI's `e2e.yml` on the PR. Locally, at least: `corepack pnpm --filter web typecheck` fails on the missing route, or the test fails on the missing link.

- [ ] **Step 3: Implement** the page, actions, component, link, activity line and payer param.

- [ ] **Step 4: Verify:** `corepack pnpm --filter web typecheck`, `corepack pnpm --filter web test`, `corepack pnpm --filter web build`, and the e2e spec (locally or in CI). Expected: all green.

- [ ] **Step 5: Commit** `feat(web): who-pays roulette`

### Task 5: Mobile

**Files:**
- Create:
  - `apps/mobile/src/app/(app)/groups/[id]/roulette.tsx`
  - `apps/mobile/test/roulette.test.tsx`
- Modify:
  - `apps/mobile/src/app/(app)/groups/[id]/index.tsx`: a "Who pays?" `Button` (variant secondary, `disabled={!online}`) linking to `/groups/${groupId}/roulette`, in the actions block
  - `apps/mobile/src/app/(app)/groups/[id]/activity.tsx`: spin entries use `spinActivity` (text plus a small detail line)
  - `apps/mobile/src/app/(app)/groups/[id]/expenses/new.tsx`: read `payer` from `useLocalSearchParams` into `newExpenseForm({ ..., payerId: payer })`

**Interfaces:**
- Consumes: Tasks 2 and 3; `useLedger`, `useGroup`, `useOffline`, `Button`, `ErrorBanner`, `problemMessage`.

Behaviour matches Task 4:
- The highlight uses `setTimeout` steps, skipped when `AccessibilityInfo.isReduceMotionEnabled()` resolves true.
- The result's "Add the bill, paid by <Name>" link goes to `/groups/${id}/expenses/new?payer=<memberId>`.
- Offline, the screen shows "Needs a connection" and Spin is disabled.

- [ ] **Step 1: Write the failing tests** in `roulette.test.tsx`:
  - Setup: `groupRoutes`, `fakeLedger`, `renderApp` and the route map style of `settle.test.tsx`, with `jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true)` and `afterEach(jest.restoreAllMocks)`.
  - `shows the server's chances`: preview returns weighted Sam 10 / You 1 → "Sam 10 tickets (91%)" and "You 1 ticket (9%)".
  - `spinning sends the shown tickets and shows the winner`:
    - The POST body is `{ id: uuid, mode: "weighted", memberIds: [...], expectedTickets: [{memberId: SAM, tickets: 10}, {memberId: ME, tickets: 1}] }`, with an `Idempotency-Key`.
    - The response's winner is SAM → "Sam pays." and the link "Add the bill, paid by Sam".
  - `changed chances are shown again with the message`: the first POST answers 409 `{code:"chances_changed"}` → the message appears, and the preview is fetched a second time.
  - `unticking leaves fewer than two and disables Spin`.
  - In the existing `expense-form.test.tsx` style: opening `/groups/${G}/expenses/new?payer=${SAM}`, filling the description and amount, and saving POSTs `payers[0].memberId === SAM`.

- [ ] **Step 2: Run, expect failure:** `corepack pnpm --filter mobile test -- roulette expense-form`. Expected: the new tests fail.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Verify:** `corepack pnpm --filter mobile test`, `corepack pnpm --filter mobile typecheck`, `corepack pnpm --filter mobile export`. Expected: all green (197 + new).

- [ ] **Step 5: Commit** `feat(mobile): who-pays roulette`
