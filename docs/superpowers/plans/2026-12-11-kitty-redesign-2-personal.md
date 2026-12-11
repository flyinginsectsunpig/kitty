# Kitty redesign, piece 2: Personal tab implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add private monthly and one-off bills and an optional monthly pay to Kitty. Show them on a new Personal tab, and
fold them into the home coin ("You owe" includes unpaid bills; "Left of your pay" once pay is set).

**Architecture:**
- **Ledger:** three new per-user tables and `/me/...` endpoints. Pay periods and due dates are worked out on read by a
  pure, unit-tested `PayPeriods` class, so nothing runs on a schedule.
- **App:** reads one `GET /me/personal` response (cached for offline). It turns that into coin totals with a pure helper
  and extends piece 1's coin faces.

**Tech Stack:** .NET 10 minimal APIs, EF Core and Postgres (dotnet-ef migrations), xunit.v3 with Testcontainers; Expo
58 React Native, expo-router, Jest; openapi-typescript client.

**Spec:** `docs/superpowers/specs/2026-12-11-kitty-redesign-2-personal-design.md`

## Global Constraints

- **Dependencies:** none new. No pulse, Kafka or schedules.
- **Privacy:** bills and pay are owner-only; another user's bill id is a 404. They're excluded from AI, MCP and every
  group view.
- **Pay period:** from payday to the day before the next payday. Payday 1–31, default 1. Days 29–31 mean the last day
  of a shorter month.
- **"Today"** is the phone's local date, sent as `today=YYYY-MM-DD`. The server never uses its own clock for periods.
- **Amounts:** `> 0` and `<= SplitCalculator.MaxTotalMinor`. Name 1–100 characters. A one-off date no more than 366 days
  after `today`. The currency must pass `Currencies.IsSupported`.
- **The app sends the currency** for bills and pay: its main currency (piece 1's `coinTotals(...).main`).
- **Writes** go through the existing Idempotency-Key middleware: every POST/PUT/PATCH/DELETE already needs a key, and
  the app's `useAction` supplies one.
- **Copy, exact:**
  - "Personal", "Your pay", "Add a bill", "Add your first bill";
  - "Rent, electricity, subscriptions: what you pay each month, so Kitty can show what's left of your pay.";
  - "Add your monthly pay to see what's left", "Not now";
  - "Amount changes each month", "Repeats monthly", "Just once";
  - "Bills this period", "still to pay";
  - "Left of your pay", "over your pay", "in bills", "friends";
  - "Count bills toward my limit", "Needs a connection".
- **The branch** is `claude/personal-tab`, cut from piece 1's branch. Commits use conventional messages with no Claude
  credit.
- **Commands:**
  - ledger: `dotnet test --project services/ledger/tests/<Project>`;
  - mobile: `corepack pnpm test` and `corepack pnpm typecheck` in `apps/mobile`.

- **Beyond the spec:** `GET /me/personal` also returns `Later`, one-off bills dated after this period, so a one-off added
  for March doesn't vanish from the tab until then. They're never counted.

## Review Focus

1. **Payday 29–31 around February:** periods tile with no gap or overlap, and each monthly bill falls exactly once per
   period (test in Task 1).
2. **A bill's day changed after it was ticked this period:** it still shows paid (the tick is found by due date within
   the period, not by an exact date) (test in Task 3).
3. **Another user's bill:** reading, updating, deleting and ticking are all 404, and nothing changes (test in Task 3).
4. **`/me/personal` failing,** or offline with no copy: Home's coin falls back to piece 1's numbers instead of erroring
   (test in Task 9).
5. **A bill in a currency that is no longer the main one:** it's left out of the coin's totals and marked on the tab
   (tests in Tasks 5 and 8).

---

### Task 1: Pay periods and due dates (pure)

**Files:**
- Create: `services/ledger/src/Kitty.Ledger/Domain/Personal/PayPeriods.cs`
- Test: `services/ledger/tests/Kitty.Ledger.UnitTests/PayPeriodTests.cs`

**Interfaces:**
- Produces:
  - `public readonly record struct Period(DateOnly Start, DateOnly End)`;
  - `PayPeriods.For(int payday, DateOnly today) -> Period`;
  - `PayPeriods.DayIn(int day, int year, int month) -> DateOnly` (day clamped to the month's length);
  - `PayPeriods.MonthlyDue(int dayOfMonth, Period p) -> DateOnly`.
- **Algorithm for `MonthlyDue`** (it guarantees exactly one occurrence per period):
  - take the first date on or after `p.Start` whose day is `dayOfMonth`, clamped to its month's length;
  - if that date is after `p.End`, use `p.End`.
- **Period start:** the latest `DayIn(payday, y, m)` that is `<= today`. End = the next one minus a day.

- [ ] **Step 1: Write failing tests** (`[Theory]` rows):
  - `For(1, 11 Dec 2026)` = 1 Dec–31 Dec;
  - `For(25, 11 Dec 2026)` = 25 Nov–24 Dec;
  - `For(25, 25 Dec 2026)` = 25 Dec–24 Jan 2027;
  - `For(31, 15 Feb 2027)` = 31 Jan–27 Feb;
  - `For(31, 28 Feb 2027)` = 28 Feb–30 Mar;
  - `MonthlyDue(1, 25 Nov–24 Dec)` = 1 Dec;
  - `MonthlyDue(30, 25 Nov–24 Dec)` = 30 Nov;
  - `MonthlyDue(31, 1 Feb–28 Feb 2027)` = 28 Feb;
  - `MonthlyDue(28, 31 Jan–27 Feb 2027)` = 27 Feb (clamped to the end).
  - **A property test** (FsCheck, already referenced): for any payday 1–31 and any date in 2026–2028, consecutive
    `For` periods tile, meaning the next start = end + 1, and `MonthlyDue` stays within the period for any day 1–31.
- [ ] **Step 2: Run them and see them fail.**
  Run `dotnet test --project services/ledger/tests/Kitty.Ledger.UnitTests -- --filter-class "*PayPeriodTests"`.
  Expected: build error, because the type is missing.
- [ ] **Step 3: Implement `PayPeriods`.**
- [ ] **Step 4: Run them and see them pass.** Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(ledger): pay periods and bill due dates`

### Task 2: Tables and migration

**Files:**
- Create: `services/ledger/src/Kitty.Ledger/Data/Entities/Personal.cs` (`PaySettings`, `Bill`, `BillPayment`, and
  `BillRepeat { Monthly, Once }`)
- Modify: `services/ledger/src/Kitty.Ledger/Data/LedgerDbContext.cs` (DbSets and model config)
- Create: migration `AddPersonalBills`
- Test: `services/ledger/tests/Kitty.Ledger.IntegrationTests/SchemaTests.cs` (extend)

**Interfaces:**
- `PaySettings`:
  - `UserId` (PK, FK User, cascade);
  - `long PayMinor`, `string Currency` (char 3), `int Payday`.
- `Bill`:
  - `Guid Id`, `Guid UserId` (FK User, cascade, indexed);
  - `string Name`, `long ExpectedMinor`, `string Currency`, `bool Varies`, `BillRepeat Repeat`;
  - `int? DayOfMonth` (Monthly), `DateOnly? OnDate` (Once);
  - `DateTimeOffset CreatedAt`, `DateTimeOffset? DeletedAt`.
- `BillPayment`:
  - `Guid BillId` (FK Bill, cascade), `DateOnly DueOn`, `long ActualMinor`, `DateTimeOffset PaidAt`;
  - PK `(BillId, DueOn)`.

- [ ] **Step 1: Write a failing schema test.** The model has the three tables, with `BillPayment`'s PK on
  `(BillId, DueOn)`. Follow the existing `SchemaTests` style.
- [ ] **Step 2: Run it and see it fail.**
- [ ] **Step 3: Add the entities and config, then create the migration.**
  `dotnet tool run dotnet-ef migrations add AddPersonalBills --project services/ledger/src/Kitty.Ledger`
- [ ] **Step 4: Run SchemaTests and the unit tests.** Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(ledger): tables for personal bills and pay`

### Task 3: `/me` personal endpoints

**Files:**
- Create: `services/ledger/src/Kitty.Ledger/Features/Personal/PersonalDtos.cs` and `PersonalEndpoints.cs`
  (`MapPersonal`)
- Modify: `services/ledger/src/Kitty.Ledger/Program.cs` (add `app.MapPersonal();` beside `app.MapNotificationSettings();`)
- Test: `services/ledger/tests/Kitty.Ledger.IntegrationTests/PersonalTests.cs`

**Interfaces** (tag `Personal`):
- **`GET /me/personal?today=YYYY-MM-DD`** → `PersonalDto(PayDto? Pay, PeriodDto Period, IReadOnlyList<BillLineDto> Bills, IReadOnlyList<BillLineDto> Later)`.
  - It returns 400 if `today` is missing or invalid.
  - The period uses `Pay?.Payday ?? 1`.
  - `Bills`: monthly bills, plus one-offs with `OnDate` in the period; not deleted; unpaid first, by `DueOn`, then
    paid.
  - `Later`: one-offs dated after the period, by date. They aren't counted.
- `PayDto(long PayMinor, string Currency, int Payday)`.
- `PeriodDto(DateOnly Start, DateOnly End)`.
- `BillLineDto(Guid Id, string Name, long ExpectedMinor, string Currency, bool Varies, string Repeat, int? DayOfMonth, DateOnly? OnDate, DateOnly DueOn, bool Paid, long? ActualMinor)`.
  - `Repeat` is `"monthly"` or `"once"`.
  - **`Paid`** means any `BillPayment` for the bill with `DueOn` in the period. `ActualMinor` comes from that record.
- **`POST /me/bills`** with `CreateBillDto(Guid Id, string Name, long ExpectedMinor, string Currency, bool Varies, string Repeat, int? DayOfMonth, DateOnly? OnDate, DateOnly Today)` → 201 `BillLineDto` (as of `Today`).
- **`PUT /me/bills/{id}`** with `UpdateBillDto` (the create fields without `Id`) → 200 `BillLineDto`.
- **`DELETE /me/bills/{id}`** → 204. It sets `DeletedAt`.
- **`PUT /me/bills/{id}/payments/{dueOn}`** with `PayBillDto(long ActualMinor)` → 204, an upsert.
  **`DELETE /me/bills/{id}/payments/{dueOn}`** → 204, idempotent.
- **`PUT /me/pay`** with `PayDto` → 200 `PayDto`. **`DELETE /me/pay`** → 204.
- **Errors:** validation uses `ApiError.Validation`, per the Global Constraints. A bill that is missing, deleted or not
  the caller's → 404.

- [ ] **Step 1: Write failing integration tests** (`[Collection(ApiCollection.Name)]`, NotificationSettingsTests style):
  - `New_user_has_no_pay_and_no_bills_and_a_calendar_month_period`:
    - `today=2026-12-11` gives period 2026-12-01–2026-12-31;
    - `Pay` is null and `Bills` is empty.
  - `Monthly_bill_falls_in_the_period_set_by_payday`:
    - with pay 1800000 ZAR on payday 25, a bill on day 1, and `today=2026-12-11`;
    - `DueOn` is 2026-12-01 and the period is 2026-11-25–2026-12-24.
  - `One_off_shows_only_in_its_period_and_waits_in_Later_before`:
    - a one-off on 2027-03-03, read with `today=2026-12-11`;
    - `Bills` is empty and `Later` has it.
  - `Ticking_records_the_actual_amount_and_unticking_clears_it`: tick with 110000, read `Paid` true and
    `ActualMinor` 110000; untick, read `Paid` false.
  - `Changing_the_day_after_ticking_keeps_it_paid_this_period` (Review Focus 2).
  - `Another_users_bill_is_not_found` (Review Focus 3):
    - user B gets 404 on PUT, DELETE and both payments calls;
    - user A's bill is unchanged.
  - `Deleted_bills_disappear`.
  - `Validation`, a `[Theory]`: amount 0, name "", day 32, an unknown currency, a one-off more than 366 days out, and a
    bad `today` → 400.
- [ ] **Step 2: Run them and see them fail.**
  Run `dotnet test --project services/ledger/tests/Kitty.Ledger.IntegrationTests -- --filter-class "*PersonalTests"`.
  Expected: FAIL, because the routes are missing.
- [ ] **Step 3: Implement the endpoints and DTOs, using `PayPeriods` from Task 1.**
- [ ] **Step 4: Run them and see them pass.** Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(ledger): personal bills and pay endpoints`

### Task 4: Contract and client

**Files:**
- Modify: `services/ledger/openapi/ledger.json`, `packages/api-client/src/schema.d.ts`

- [ ] **Step 1: Regenerate the contract.**
  `KITTY_UPDATE_OPENAPI=1 dotnet test --project services/ledger/tests/Kitty.Ledger.IntegrationTests -- --filter-class "*OpenApiTests"`.
  Then `corepack pnpm --filter @kitty/api-client generate`.
- [ ] **Step 2: Check it.** Run `OpenApiTests` without the variable: PASS. Run `corepack pnpm typecheck` in
  `apps/mobile` and `apps/web`: PASS. The schema now has `/me/personal`, `/me/bills` and `/me/pay`.
- [ ] **Step 3: Commit.** Message: `chore(api): contract and client for personal bills`

### Task 5: Personal totals for the coin (mobile, pure)

**Files:**
- Create: `apps/mobile/src/personal/totals.ts`
- Test: `apps/mobile/test/personal-totals.test.ts`

**Interfaces:**
- Consumes: `components["schemas"]["PersonalDto"]` from `@kitty/api-client`.
- Produces:
  - `type PersonalTotals = { unpaid: number; committed: number; pay: number | null; periodEnd: string; otherCurrency: number }`;
  - `personalTotals(p: PersonalDto, main: string): PersonalTotals`.
- **What each field means:**
  - `unpaid` = the sum of `ExpectedMinor` for unpaid bills in `main`;
  - `committed` = unpaid expected + paid `ActualMinor` in `main`;
  - `pay` = `PayMinor` if the pay currency is `main`, otherwise null;
  - `otherCurrency` = the count of bills not in `main`.

- [ ] **Step 1: Write failing tests.**
  - Unpaid and paid mix: rent 600000 unpaid, Netflix 19900 paid at actual 19900, electricity 80000 unpaid →
    `unpaid` 680000, `committed` 699900.
  - Paid at a different actual: expected 80000, paid at 110000 → `committed` includes 110000.
  - A bill in EUR is left out, and `otherCurrency` is 1 (Review Focus 5).
  - Pay in another currency → `pay` null.
- [ ] **Step 2: Run them and see them fail.** Run `corepack pnpm test -- personal-totals`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and see them pass.**
- [ ] **Step 5: Commit.** Message: `feat(mobile): personal totals for the coin`

### Task 6: Coin faces with bills and pay

**Files:**
- Modify: `apps/mobile/src/home/faces.ts`, `apps/mobile/src/home/Coin.tsx`
- Test: `apps/mobile/test/home-faces.test.ts` (extend)

**Interfaces:**
- **New signature:** `coinFaces(t: CoinTotals, limit: Amount | null, personal: PersonalTotals | null = null, countBills = true)`.
- **`Face.label`** gains `"Left of your pay"`. `Face.ring.tone` gains `"left"`, which draws in `c.owed`.
- **The `Coin` component** gains `personal?: PersonalTotals | null` and `countBills?: boolean`, and passes them through.
- **Without pay** (`personal` null, or `personal.pay` null):
  - owe amount = `t.owe + unpaid`;
  - owe line splits the parts: `` `${fmt(t.owe)} friends · ${fmt(unpaid)} bills` `` when both are > 0;
    `` `${fmt(unpaid)} in bills` `` when only bills; piece 1's line otherwise;
  - extras and limit parts are appended as in piece 1;
  - **limit maths** uses `t.owe + (countBills ? unpaid : 0)`.
- **With pay:**
  - **front:** "Left of your pay", amount `fmt(left)` where `left = pay − committed − t.owe`;
    - line `` `of ${fmt(pay)} · until ${dayMonth(periodEnd)}` ``;
    - ring `{ tone: "left", fraction: max(0, left) / pay }`;
  - **when `left < 0`:** amount `fmt(0)`, line `` `${fmt(-left)} over your pay` ``, `lineTone: "owes"`, full owes ring;
  - **back:** "You owe" `fmt(t.owe + unpaid)`, line `` `${fmt(t.owe)} friends · ${fmt(unpaid)} bills · you're owed ${fmt(t.owed)}` ``.
  - `dayMonth(iso)` is the existing helper in `src/lib/day-month.ts` ("24 Dec").

- [ ] **Step 1: Write failing tests** for each case above, using `fmt = formatMoney`:
  - owe with friends + bills;
  - owe with bills only;
  - limit counts bills by default, and doesn't with `countBills=false`;
  - left of pay;
  - over pay;
  - the back breakdown;
  - piece 1's existing tests still pass unchanged (defaults).
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the whole mobile suite.**
- [ ] **Step 5: Commit.** Message: `feat(mobile): the coin counts bills and shows what's left of your pay`

### Task 7: "Count bills toward my limit" switch

**Files:**
- Modify: `apps/mobile/src/home/limit.ts`, `apps/mobile/src/app/(app)/limit.tsx`
- Test: `apps/mobile/test/account.test.tsx`, `apps/mobile/test/home-limit.test.tsx`

**Interfaces:**
- `loadCountBills(userKey): Promise<boolean>` (default true) and `saveCountBills(userKey, on: boolean)`, under the key
  `kitty.owingLimit.countBills.${userKey}`.
- `useOwingLimit()` also returns `countBills: boolean` and `setCountBills(on: boolean): Promise<void>`.

- [ ] **Step 1: Write failing tests.**
  - Unit: it defaults to true, persists false, and is kept separate per user.
  - Screen: the limit screen has a switch labelled "Count bills toward my limit", on by default; turning it off
    persists.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.** It's a React Native `Switch` with that `accessibilityLabel`.
- [ ] **Step 4: Run them and see them pass.**
- [ ] **Step 5: Commit.** Message: `feat(mobile): choose whether bills count toward the owing limit`

### Task 8: Personal tab, bill form, pay

**Files:**
- Create:
  - `apps/mobile/src/app/(app)/(tabs)/personal.tsx`;
  - `apps/mobile/src/app/(app)/bills/new.tsx`, `apps/mobile/src/app/(app)/bills/[id].tsx`;
  - `apps/mobile/src/app/(app)/bills/paid.tsx` (params `id`, `dueOn`: the actual-amount screen for "varies" bills);
  - `apps/mobile/src/app/(app)/pay.tsx`;
  - `apps/mobile/src/personal/BillForm.tsx`, `apps/mobile/src/personal/BillRow.tsx`. "Today" is the existing
    `localToday()` from `src/lib/day-month.ts`.
- Modify: `apps/mobile/src/app/(app)/(tabs)/_layout.tsx` (a Personal tab between Groups and Me; `TabIcon` gains
  `"personal"`, a wallet outline).
- Test: `apps/mobile/test/personal.test.tsx`, `apps/mobile/test/tabs.test.tsx`

**Interfaces:**
- **The tab** loads `useCachedLoad("personal", () => ledger.GET("/me/personal", { params: { query: { today: localToday() } } }))`.
  The main currency comes from the cached `groups` load via `coinTotals`.
- **Rows:**
  - a circle toggle with the accessibility label `` `${name}, ${paid ? "paid" : "unpaid"}` ``;
  - tapping it sends PUT or DELETE `.../payments/{dueOn}`;
  - for a `Varies` unpaid bill it opens `/bills/paid` instead.
  - **Amount text:** `~` + the expected amount when varies and unpaid; the actual amount when paid.
- **The pay card** shows when there are bills, no pay, and the phone hasn't stored `kitty.personal.payPromptDismissed.${userKey}`.
- **The empty state** uses `CatArt layer="asleep"` and the spec's copy.
- **Offline:** writes are disabled, with "Needs a connection", as on the Groups tab.

- [ ] **Step 1: Write failing tests** against the fake ledger:
  - an empty list shows "Add your first bill" and the explainer;
  - bills show with "Bills this period" and "still to pay" totals;
  - ticking a fixed bill sends PUT with the expected amount;
  - ticking a "varies" bill opens the actual-amount screen, and saving 110000 sends it;
  - adding a monthly bill posts `Repeat:"monthly"`, the day, the main currency and today;
  - adding a one-off posts `OnDate`;
  - the pay card appears after the first bill, and "Not now" hides it after a re-render;
  - a bill in EUR is marked "Not counted: EUR" (Review Focus 5);
  - offline, "Add a bill" is disabled;
  - the tabs test now includes Personal.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the full suite and typecheck.**
- [ ] **Step 5: Commit.** Message: `feat(mobile): the Personal tab with bills and pay`

### Task 9: Home uses bills and pay

**Files:**
- Modify: `apps/mobile/src/app/(app)/(tabs)/home.tsx`
- Test: `apps/mobile/test/home.test.tsx` (extend)

**Interfaces:**
- **Home** loads the same `"personal"` cached query as Task 8, and passes `personalTotals(data, main)` (or null when it
  isn't loaded or failed) and `countBills` to `Coin`.
- **"Set a limit"** keeps its piece 1 behaviour.

- [ ] **Step 1: Write failing tests.**
  - With rent 600000 unpaid and friends 36700, the coin shows "You owe" `fmt(636700)` with the line
    `` `${fmt(36700)} friends · ${fmt(600000)} bills` ``.
  - With pay set, the coin shows "Left of your pay".
  - When `/me/personal` returns 500, the coin shows piece 1's "You owe" `fmt(36700)` (Review Focus 4).
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the full suite and typecheck.**
- [ ] **Step 5: Commit.** Message: `feat(mobile): home coin counts bills and pay`

### Task 10: Check on the emulator

- [ ] **Step 1: Run the full checks.** Ledger unit and integration tests, and the mobile tests and typecheck. All pass.
- [ ] **Step 2: Check the app on the emulator.** Rebuilding isn't needed (no native changes): run Metro without `CI=1`.
  Point the app at a local ledger running these migrations, or note that the deployed server doesn't have them yet.
- [ ] **Step 3: Run through the flow,** in dark and light mode:
  - add a monthly bill and a "varies" bill;
  - tick both;
  - set pay;
  - see "Left of your pay" on Home;
  - flip the coin;
  - turn the limit switch off;
  - check the Personal tab offline.
