# Kitty Phase 6c Kitty Wrapped: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A fun recap of a group's spending for any date range, on web and Android, with a picture card to share. The numbers come from the ledger, the words from the AI, with built-in lines when the AI isn't there.

**Architecture:**
- A pure `WrappedFacts` in the ledger works out the moments, served at `GET /groups/{id}/wrapped`.
- The AI service's `POST /wrapped` reads those facts as the person and writes a title and lines. Only the group part is sent to the model. Answers are cached for 24 h by a hash of the facts, and model calls are limited to 20 per person per hour.
- The apps always fetch the facts from the ledger and ask the AI for words. On any AI failure they use the built-in lines from `@kitty/core`. The AI service mirrors that wording, and a shared fixture keeps the two in step.
- Web draws the share card with `next/og` at `POST /wrapped/card`, which needs no session. Android posts to the same route and shares the PNG.

**Tech Stack:**
- .NET minimal APIs, xUnit
- FastAPI, pytest
- `@kitty/core` (vitest)
- Next.js 16 (`next/og`), Playwright
- Expo Router (jest-expo), `expo-sharing`, `expo-file-system`

**Spec:** `docs/superpowers/specs/2026-11-30-kitty-phase6c-wrapped-design.md`

## Global Constraints

- **Moments, in order:** `title`, `total`, `bigOne`, `banker`, `where`, `busiest`, `you`. A moment whose fact is null is left out.
- **Currency:**
  - Amounts are in the group's currency: the row's own amount when it's in the group's currency, its `ConvertedAmountMinor` otherwise. Per-member payer and share amounts of foreign rows go through `FxConverter.Spread(…, FxRate, …)`.
  - Foreign rows with no rate are left out and counted in `excludedCount`. Deleted expenses are left out; settlements are never counted.
  - The big one is chosen in the group's currency but shown in its own currency.
- **The AI never sees `you`**, never changes a number, and is used for every moment except `you`.
- **Built-in wording, exactly:**
  - Title: `{groupName} Wrapped`
  - Total: `{count} expense(s), {total} in all.`, plus ` That's about {perPerson} each.` when `memberCount > 1`
  - Big one: `The big one: {description}, {amount}, paid by {paidBy}.`
  - Banker: `{name} covered {percent}% of everything. Legend.`
  - Where: `Most of it went on {category}: {total}.`
  - Busiest: `{day} was the busiest day, with {count} expenses.`
  - You: `You were in {count} of them. Your share: {share}.`, or `You sat this one out.` when count is 0
  - Empty range: `Nothing was spent in these dates.`
- **Dates** are written `30 Nov 2026`, with English month abbreviations, in TS and Python alike. A range reads `12 Mar 2026 – 30 Nov 2026`, or a single day when first equals last.
- **AI output is accepted only when** the title is ≤ 60 characters, each line is ≤ 140 characters, there are no line breaks, and every run of digits appears in the facts' text. Anything else falls back to the built-in line.
- **Card:**
  - Body `{ title, dates, facts }`: title 1–60 characters, dates 1–40, 1–3 facts of 1–80 characters each, body ≤ 2 KB.
  - The PNG is 1080×1350.
  - 30 requests per minute per client IP. The IP comes from the last `X-Forwarded-For` entry only when `TRUST_PROXY_HEADERS=true`.
- **New dependencies:** `expo-sharing` and `expo-file-system` on mobile only, at the versions Expo's `bundledNativeModules` pins (install with `pnpm add`). Nothing else is new.
- **Offline on Android:** the button is disabled, and "Needs a connection" shows.
- Conventional commits with no attribution lines. Never commit `apps/web/next-env.d.ts`.

## Review Focus

1. **A range with expenses only in a currency with no rate.** Expected: it's treated like an empty range, with "2 older expenses have no rate yet" shown, and no division by zero. (Task 1: `Only_unconverted_rows_is_empty_with_excluded_count`.)
2. **The AI returns a line with a made-up number** ("R 9 999"). Expected: that line falls back to the built-in one. (Task 3: `test_line_with_unknown_number_falls_back`.)
3. **Two people open the same Wrapped.** Expected: one model call and the same lines for both, and the second open doesn't use the limit. (Task 3: `test_same_facts_share_one_model_call`.)
4. **A one-expense group.** Expected: no busiest day, and the total reads "1 expense". (Task 1, Task 2.)
5. **The card route is sent oversized or wrong-shaped input**, or more than 30 requests a minute. Expected: 400 or 429, and nothing is drawn. (Task 4.)

## Rulings made while planning

- **The default range is "Everything", not "This year for groups older than a year".**
  - Why: the group's creation date isn't in `GroupDto`, and "This year" would be empty for a trip group in January.
  - Cost if wrong: a long-running group first opens all-time, and one tap switches it.
- **The facts carry `firstOn` and `lastOn`** (the first and last expense dates in the range), so the title card and the card show real dates even for "Everything".

---

### Task 1: Wrapped facts in the ledger

**Files:**
- Create: `services/ledger/src/Kitty.Ledger/Domain/Wrapped/WrappedFacts.cs` (pure), `services/ledger/src/Kitty.Ledger/Features/Spending/WrappedEndpoints.cs`
- Modify: `Program.cs` (`group.MapWrapped();`), `services/ledger/openapi/ledger.json`, `packages/api-client/src/schema.d.ts` and `index.ts` (export `WrappedDto`)
- Test: `services/ledger/tests/Kitty.Ledger.UnitTests/WrappedFactsTests.cs`, `services/ledger/tests/Kitty.Ledger.IntegrationTests/WrappedTests.cs`

**Interfaces (JSON camelCase; `Money` is the existing `MoneyDto { currency, minor, text }`):**

```
WrappedDto { groupName, from?, to?, firstOn?, lastOn?, empty, excludedCount,
  group: { total: Money, count, memberCount, perPerson: Money?, bigOne: { description, amount: Money, paidBy, date }?,
           banker: { name, percent }?, topCategory: { category, total: Money }?, busiestDay: { date, count }? },
  you: { share: Money, count } }
```

- `WrappedFacts.Compute(string groupCurrency, IReadOnlyList<Expense> rows, Guid me, IReadOnlyDictionary<Guid,string> names)` returns the `group`, `you`, `firstOn`, `lastOn`, `excludedCount` and `empty` parts. `empty` is true when no row counts.
- **memberCount:** members with a share above 0 in a counted row.
- **perPerson:** `(total + memberCount / 2) / memberCount`; null when memberCount is 0.
- **bigOne:** the largest group-currency amount; ties go to the later date, then the id. `paidBy` is the payer's name, or `"{n} people"`.
- **banker:** the member with the largest group-currency payments; ties go to the name, ordinally. `percent = round(100 × paid ÷ total)`. Null when the total is 0.
- **topCategory:** the largest group-currency sum; ties go to the name, ordinally.
- **busiestDay:** the date with the most counted rows; ties go to the earliest date. Null when that count is below 2.
- **Endpoint:** `GET /groups/{groupId}/wrapped?from=&to=`, operation `GetWrapped`, tag `Spending`. A `from` after `to` gives 400 `validation_failed`. It's member-only, like every group route.

- [ ] **Step 1: Failing unit tests** (members A, B, C; ZAR group):
  - `Totals_and_per_person`: A pays R300 split A/B/C, B pays R100 split A/B → total `40000`, count 2, memberCount 3, perPerson `13333`.
  - `Big_one_is_largest_in_group_currency_shown_in_its_own`: a USD 50 row converted to R900 beats R300 → `bigOne.amount` is USD 5000.
  - `Banker_has_the_largest_share_of_payments`: A 30000 of 40000 → A, 75.
  - `Busiest_day_needs_two`: one row per day → null; two rows on 1 Nov and two on 3 Nov → 1 Nov, 2.
  - `Only_unconverted_rows_is_empty_with_excluded_count`: one USD row with no rate → `empty`, `excludedCount` 1, all moments null, no exception.
  - `You_is_my_share_and_count`.
  - `Foreign_payers_and_shares_are_spread_at_the_saved_rate`.
- [ ] **Step 2:** `dotnet test services/ledger/tests/Kitty.Ledger.UnitTests --filter WrappedFactsTests`. Expected: build error, because `WrappedFacts` doesn't exist.
- [ ] **Step 3:** Implement `WrappedFacts`.
- [ ] **Step 4:** The same command. Expected: 7 pass.
- [ ] **Step 5: Failing integration tests** `WrappedTests`:
  - `Wrapped_matches_the_spending_total`
  - `Dates_filter_and_first_last_on`
  - `From_after_to_is_rejected`
  - `Non_member_gets_404`
  - `Deleted_expenses_and_settlements_do_not_count`
- [ ] **Step 6:** Implement the endpoint (it loads rows as `SpendingEndpoints` does, plus names and the group's name and currency).
- [ ] **Step 7:** Regenerate:
  ```bash
  KITTY_UPDATE_OPENAPI=1 dotnet test …IntegrationTests --filter OpenApiTests
  corepack pnpm --filter @kitty/api-client generate
  ```
  Then export `WrappedDto`. Run both ledger test projects. Expected: all green.
- [ ] **Step 8: Commit** `feat(ledger): wrapped facts for a date range`

### Task 2: Built-in lines and the shared fixture (`@kitty/core`)

**Files:**
- Create: `contracts/fixtures/wrapped-lines.json`, `packages/core/src/wrapped.ts`
- Modify: `packages/core/src/index.ts`, `packages/core/src/errors.ts` (nothing new unless a code is missing)
- Test: `packages/core/test/wrapped.test.ts`

**Interfaces:**
- `type Moment = "title" | "total" | "bigOne" | "banker" | "where" | "busiest" | "you"`
- `formatDay(iso: string): string`, giving `"30 Nov 2026"`
- `datesLabel(firstOn?: string | null, lastOn?: string | null): string`
- `builtinWrapped(facts: WrappedDto): { title: string; lines: Partial<Record<Exclude<Moment, "title">, string>> }`: lines for non-null moments only, `you` included
- `moments(facts: WrappedDto, words: { title: string; lines: Partial<Record<string, string>> }): { key: Moment; line: string }[]`: the order from Global Constraints. It uses the AI line when present, otherwise the built-in one, and always the built-in `you`.
- `type WrappedPreset = "thisMonth" | "lastMonth" | "thisYear" | "everything"`
- `wrappedRange(preset: WrappedPreset, today: string): { from?: string; to?: string }`
- **Fixture** `wrapped-lines.json`: `[{ name, facts: <WrappedDto without "you">, expected: { title, lines: { total, bigOne?, banker?, where?, busiest? } } }]`. It has at least 4 cases: a full one, one expense (singular, no busiest), one person (no "each"), and a big one paid by several people.

- [ ] **Step 1: Failing tests:**
  - every fixture case gives `builtinWrapped(facts)` equal to `expected` (excluding `you`);
  - `formatDay("2026-11-30") === "30 Nov 2026"`;
  - `datesLabel` for a range and for a single day;
  - the `you` line for count 0 and for count 3;
  - `moments` prefers AI lines but never for `you`, keeps the order, and leaves out null moments;
  - `wrappedRange` gives last month across a year boundary (`today` 2026-01-15 → 2025-12-01..2025-12-31), and `everything` gives `{}`.
- [ ] **Step 2:** `corepack pnpm --filter @kitty/core test`. Expected: the new tests fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Tests pass, and the typecheck is clean.
- [ ] **Step 5: Commit** `feat(core): wrapped moments, built-in lines and ranges`

### Task 3: AI service `POST /wrapped`

**Files:**
- Create:
  - `services/ai/src/kitty_ai/wrapped/__init__.py`
  - `wrapped/lines.py`: `builtin(facts) -> Words`, `format_day`
  - `wrapped/writer.py`: `write(chat, facts) -> Words | None` and `accept(text, facts) -> bool`
  - `wrapped/routes.py`: `make_wrapped_router(settings, verifier, chat, http_client)`
- Modify: `services/ai/src/kitty_ai/ledger.py` (`LedgerReader.wrapped(group_id, from_, to) -> dict`), `main.py` (include the router), `services/ai/README.md` (endpoint list)
- Test: `services/ai/tests/test_wrapped_lines.py` (the shared fixture), `services/ai/tests/test_wrapped_writer.py`, `services/ai/tests/test_wrapped_routes.py`

**Interfaces:**
- Request: `POST /wrapped` with `{ groupId, from?, to? }` and the person's bearer token.
- 200 response: `{ "title": str, "lines": { total?, bigOne?, banker?, where?, busiest? }, "source": "ai" | "built-in" }`.
- Errors:
  - 401 `unauthorized`
  - 400 `validation_failed` (bad body)
  - 404 `not_found` (the ledger said 404)
  - 503 `ai_unavailable` (the ledger couldn't be reached)
- **Model use:**
  - It goes through the existing `ChatModel.turn(system, steps, None)`. The prompt asks for JSON `{ title, lines }` and gets only `groupName`, `firstOn`, `lastOn`, `excludedCount` and `group`.
  - `ModelUnavailable`, `RateLimited`, `UnusableOutput`, bad JSON or a rejected line fall back to built-in, per line, or entirely.
- **Cache:** a dict keyed by `sha256(json.dumps(facts without "you", sort_keys=True))`, holding `(expires, Words)` for 24 h, capped at 500 entries (the oldest go first). A hit never touches the limiter.
- **Limit:** `RateLimiter(20, 3600)` keyed by `caller.sub`, checked just before a model call. When it's hit, the answer is built-in, with no 429.
- **Empty facts:** built-in, with no model call.

- [ ] **Step 1: Failing tests:**
  - `test_builtin_matches_shared_fixture` (parametrized over `contracts/fixtures/wrapped-lines.json`)
  - `test_format_day`
  - `test_ai_lines_are_used_when_valid` (source `ai`)
  - `test_line_with_unknown_number_falls_back`
  - `test_too_long_title_falls_back`
  - `test_model_down_gives_builtin` (source `built-in`, 200)
  - `test_same_facts_share_one_model_call`: two different users, same facts → FakeChat called once, same body
  - `test_limit_reached_gives_builtin`
  - `test_cache_hit_does_not_spend_limit`
  - `test_you_is_never_sent_to_the_model`: the facts' `you.share.text` isn't in any prompt FakeChat saw
  - `test_empty_range_skips_the_model`
  - `test_ledger_404_is_404`
  - `test_no_token_is_401`
- [ ] **Step 2:** `uv run pytest tests/test_wrapped_lines.py tests/test_wrapped_writer.py tests/test_wrapped_routes.py -q` (in `services/ai`). Expected: import errors.
- [ ] **Step 3:** Implement. Follow `ask/routes.py` for auth, errors and logging. Logs carry the source, cache hit and ms, never facts or lines.
- [ ] **Step 4:** The same command passes. Then `uv run pytest -q` and `uv run ruff check`. Expected: all green.
- [ ] **Step 5: Commit** `feat(ai): wrapped words with built-in fallback, shared cache and its own limit`

### Task 4: Share card route (web)

**Files:**
- Create: `apps/web/src/app/wrapped/card/route.tsx`, `apps/web/src/lib/wrapped-card.ts` (`parseCard`, a fixed-window per-key limiter `allowCard(key, now)`)
- Modify: `apps/web/src/lib/client-ip.ts` (add `clientIp(headers: Headers, trustProxy: boolean): string`, giving the last `X-Forwarded-For` entry when trusted and valid, else `"unknown"`)
- Test: `apps/web/test/wrapped-card.test.ts`

**Interfaces:**
- `parseCard(body: unknown): { title: string; dates: string; facts: string[] } | null`: applies the Global Constraints caps and trims.
- `allowCard(key: string, now: number): boolean`: 30 per 60 s per key.
- `POST /wrapped/card`:
  - 400 `{code:"validation_failed"}` for a bad body or one over 2 KB
  - 429 `{code:"rate_limited"}`
  - otherwise a 1080×1350 `image/png` with `Cache-Control: no-store`
- Card layout:
  - the Kitty brand colour background;
  - the title large, the dates small;
  - the facts as three stacked lines;
  - "Made with Kitty" at the bottom.

- [ ] **Step 1: Failing tests:**
  - `parseCard` accepts a valid card;
  - it rejects a 61-character title, 4 facts, an empty fact, and a non-string;
  - `allowCard` allows 30 and then refuses within a minute, and allows again after 60 s;
  - `clientIp` takes the last forwarded entry only when trusted.
- [ ] **Step 2:** `corepack pnpm --filter web test`. Expected: fails.
- [ ] **Step 3:** Implement the libraries and the route (read `node_modules/next/dist/docs/01-app/03-api-reference/04-functions/image-response.md` first).
- [ ] **Step 4:** Run the web tests and typecheck: pass. The PNG itself is proved in Task 5's e2e.
- [ ] **Step 5: Commit** `feat(web): share card image for Kitty Wrapped`

### Task 5: Web Wrapped page

**Files:**
- Create: `apps/web/src/app/groups/[id]/wrapped/page.tsx` (server), `apps/web/src/components/WrappedStory.tsx` (client), `e2e/tests/wrapped.spec.ts`
- Modify:
  - `apps/web/src/lib/ai.ts`: `wrappedWords(groupId, from?, to?) => Promise<{ title; lines } | { error }>`, using `post("/wrapped", …)`
  - `apps/web/src/app/groups/[id]/page.tsx`: a "Kitty Wrapped" link next to "Who pays?" (the grid becomes two secondary buttons in one row)
  - `e2e/README.md`: six journeys

**Behaviour:**
- `searchParams.range` (a `WrappedPreset`, default `everything`) or `from`/`to` pick the range via `wrappedRange`.
  - Preset buttons are links.
  - "Custom" is a small GET form with two `<input type="date">` fields, named `from` and `to`.
- The page loads the facts from the ledger (`unwrap`) and the words from `wrappedWords`. On `{ error }` it uses `builtinWrapped`.
- `WrappedStory` shows one moment at a time:
  - the title card first (title plus `datesLabel`);
  - Next and Back buttons, plus the arrow keys;
  - "1 of 6".
- With excluded rows, the title card notes "{n} older expense(s) have no rate yet".
- An empty range shows "Nothing was spent in these dates." with the range picker, and no story.
- **Share:**
  - POST to `/wrapped/card` with the title, `datesLabel`, and the total, big one and banker lines (built-in or AI, whichever is shown), clipped to 80 characters.
  - Then `navigator.share({ files: [png] })` when `navigator.canShare` allows it, otherwise a download named `kitty-wrapped.png`.
  - Errors show `ErrorBanner`.

- [ ] **Step 1: Failing e2e test** `wrapped.spec.ts`:
  - `groupWithTwo`; Thandi adds "Petrol" R200 and "Braai" R300.
  - She opens "Kitty Wrapped" and sees `{group name} Wrapped` (the e2e stack has no AI service, so built-in).
  - Next shows `/^2 expenses, R\s500,00 in all\./`.
  - Next shows `/^The big one: Braai, R\s300,00, paid by You?/`. The built-in line uses the member's name; assert the name.
  - `page.request.post("/wrapped/card", { data: { title: "T", dates: "D", facts: ["F"] } })` returns 200 with content type `image/png`.
- [ ] **Step 2:** Run it against the local stack (`deploy/compose/e2e-up.sh`, then `pnpm --filter e2e exec playwright test tests/wrapped.spec.ts`). Expected: it fails with no "Kitty Wrapped" link.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:**
  - Run web typecheck and tests.
  - Rebuild the web image, then run the wrapped spec and the full e2e suite. Expected: all pass.
- [ ] **Step 5: Commit** `feat(web): Kitty Wrapped`

### Task 6: Android Wrapped

**Files:**
- Create: `apps/mobile/src/app/(app)/groups/[id]/wrapped.tsx`, `apps/mobile/test/wrapped.test.tsx`
- Modify:
  - `apps/mobile/package.json` and the lockfile: `expo-sharing`, `expo-file-system`
  - `apps/mobile/test/setup.ts`: jest mocks for both
  - `apps/mobile/src/ai.tsx`: `AiClient.wrapped(groupId, from?, to?)`
  - `apps/mobile/src/app/(app)/groups/[id]/index.tsx`: a "Kitty Wrapped" button, `disabled={!online}`
  - `apps/mobile/README.md`: a rebuild note for the new native modules

**Behaviour:** the same as web.
- The range is chosen with preset chips; there's no custom picker on mobile in this phase (ruling: "Custom" on mobile is deferred, and web has it).
- The story uses Next and Back buttons.
- **Share:**
  - `fetch(`${config.webUrl}/wrapped/card`, POST)` → bytes.
  - `new File(Paths.cache, "kitty-wrapped.png").write(bytes)`.
  - `Sharing.shareAsync(file.uri, { mimeType: "image/png" })`.
  - On failure it shows the error text.
- Offline, the screen says "Needs a connection".

- [ ] **Step 1: Install** with `corepack pnpm --filter mobile add expo-sharing@<pinned> expo-file-system@<pinned>`, using the versions from `expo/bundledNativeModules.json`. Add the jest mocks.
- [ ] **Step 2: Failing tests** in `wrapped.test.tsx` (fake ledger plus a fake `AiClient`):
  - `shows the title card then the moments in order`
  - `uses built-in lines when the AI fails`
  - `your bit is always the built-in line`
  - `an empty range says so`
  - `share posts the card and opens the share sheet` (asserts the POST body's three facts and `shareAsync` called with a `.png` uri)
  - in `waiting-to-sync.test.tsx`'s offline test: the "Kitty Wrapped" button is disabled.
- [ ] **Step 3:** `corepack pnpm --filter mobile test -- wrapped waiting-to-sync`. Expected: fails.
- [ ] **Step 4:** Implement.
- [ ] **Step 5:** Run `corepack pnpm --filter mobile test`, `typecheck` and `export`. Expected: all green.
- [ ] **Step 6: Commit** `feat(mobile): Kitty Wrapped`. CI's Android workflow will run because `package.json` changed: an arm64 build of about 30 minutes.
