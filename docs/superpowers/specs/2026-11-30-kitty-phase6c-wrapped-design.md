# Kitty Phase 6c: Kitty Wrapped (design)

Agreed with the owner on 2026-11-30.
- **What it is:** a fun summary of what happened in a group, "as opposed to a boring dashboard or AI listing things out".
- **Sharing:** the owner chose option B, which adds a picture card to share, over a recap that stays in the app.
- **How it's built:** the owner chose approach 1. The ledger works out the facts, the AI service writes the words, and web draws the card.
- **When it's available:** at any time, for a date range the person picks, rather than year-end only (agreed when Phase 6 was ordered).

Parent: `2026-11-15-kitty-design.md` §6 item 13 ("year-end **Kitty Wrapped** per group (AI-written recap from aggregated stats, shareable image card)").

## Why

A group that's been away together, or shared a flat for a year, has a story in its expenses. Kitty already keeps the
numbers, but numbers alone are a dashboard. Wrapped tells the story back with a bit of fun, so the group can enjoy it
and post it.

## Goals

- **A "Kitty Wrapped" button on the group page**, on web and Android. It opens the recap for a date range.
- **Date ranges** (my call):
  - **Presets:** "This month", "Last month", "This year", "Everything".
  - **Custom:** a from/to date.
  - **Default:** "Everything" for a group younger than a year, otherwise "This year".
- **The recap is a handful of moments, shown one at a time** (tap or swipe to the next). Each moment has one big fact and one short, playful line. The moments:
  1. **The title card:** an AI-written title for the period, e.g. "The Great Durban Braai Tour", plus the dates.
  2. **The total:** what the group spent and how many expenses there were, plus the cost per person (total ÷ the number of people who had a share).
  3. **The big one:** the biggest expense, what it was, who paid it, and how much.
  4. **The group's banker:** who paid for the largest share of everything, as a percentage.
  5. **Where it went:** the top category and its total; the AI may make it human ("Mostly braai").
  6. **The busiest day:** the date with the most expenses, and how many.
  7. **Your bit** (shown to the viewer only): your share of the total, and how many expenses you were in.
- **A moment with nothing to say is left out.** For example, a group with one expense has no busiest day.
- **The share card:**
  - one picture with the title, the dates, and three facts: the total, the big one and the banker;
  - Kitty's name and look;
  - no balances, no "owes", no personal share.
  - On web there's a "Share" button (Web Share API with the image, else a download). On Android, the share sheet.
- **Numbers come from the ledger, words from the AI.**
  - The AI gets only the computed facts (amounts already formatted, names, categories, dates, descriptions of the top items), never raw expenses or balances.
  - The AI writes the title and one line per moment. It may not change or invent a number. Its output is checked: anything that isn't a short line of plain text falls back to the built-in line.
- **It always works:** when the AI is unavailable, over its hourly limit, or answers badly, Wrapped shows built-in lines ("The big one: Accommodation, R 4 800, paid by Thandi."). The recap is never blocked on the AI.
- **The tone:** playful and warm, in the app's existing voice, using South African English and rands.

## Non-goals

- Year-end push notifications or emails ("Your 2026 Wrapped is ready").
- Video, animation-heavy slides, or music.
- Comparing groups or people across groups.
- Wrapped offline. On Android the button shows "Needs a connection" when offline.
- Saving or publishing a Wrapped as a page anyone can open by link.

## Anti-goals

- **Teasing or shaming anyone about money:** no "Sam still owes R 500", no ranking of who owes, no "cheapest friend". The banker moment praises; nothing calls out debt.
- **A number the AI made up**, or one that differs from the ledger.
- **A dashboard:** charts, tables, or every category listed.
- **Group money leaving Kitty without someone choosing to share it.**

## Constraints

- **Currencies:**
  - Totals are in the group's currency, using each row's saved rate, the same as the spending view's converted total.
  - Rows with no rate are left out and counted ("2 older expenses have no rate yet").
  - The big one is compared in the group's currency but shown in its own currency.
- **Deleted expenses don't count. Settlements aren't spending** (the same as the spending view).
- **The AI service's existing per-person hourly limit applies.** Built-in lines are used when it's hit.
- **New Android dependencies:** `expo-sharing`, and `expo-file-system` to save the picture before sharing. Both are native, so the app needs a rebuild.
- **No new web dependency:** the card is drawn with Next.js's built-in `ImageResponse` (`next/og`).

## Approaches considered

1. **The ledger works out the facts, the AI service writes the words, and web draws the card (chosen).**
   - The numbers stay exact and testable in the ledger, and the fun lives in the words.
   - There's one card design for both apps.
   - Cost: two Android add-ons and a native rebuild.
2. **The same, but the phone draws its own card** (`react-native-view-shot`). This means two card designs to keep in step. Not chosen.
3. **The AI service works it all out from the existing spending and expense-line lists.** It would have to page through every expense, would be slower and harder to test, and would make the AI service own the numbers. Not chosen.

## Decided (my calls; the owner can overrule them)

- **Ledger:** `GET /groups/{groupId}/wrapped?from=&to=` returns the facts for the moments above.
  - It includes `memberCount` (people with a share) and the viewer's own share and count.
  - It reports `excludedCount` for rows with no rate, and `empty: true` when there are no expenses in the range.
  - `from` and `to` are optional, as in `/spending`.
  - Read-only; member-only, like every group route.
- **AI service:** `POST /wrapped`, called with the person's token, the same way Ask Kitty is.
  - It reads the facts from the ledger itself, so a client can't feed it made-up numbers.
  - It returns `{ title, lines: { [moment]: string }, source: "ai" | "built-in" }`.
  - It holds the answer for the same facts (a hash of them) for 24 hours, in memory. Opening the same Wrapped again doesn't spend the limit, and everyone sees the same lines.
- **The card renderer:** a web route, `POST /wrapped/card`, returns a PNG drawn from `{ title, dates, facts: [three short strings] }`.
  - It holds no group data; it only draws what it's sent.
  - It works without a session (so the Android app can use it), with tight length caps and a per-IP rate limit.
  - Web uses it the same way.
- **Empty range:** "Nothing was spent in these dates", with a way to change the range. No AI call.
- **Where it shows:**
  - Web: `/groups/[id]/wrapped`. Android: a screen under the group.
  - The button sits on the group page next to "Who pays?".

## Settled after the builder check

These are my calls. The owner can overrule any of them.

- **"Your bit" always uses a built-in line, and the viewer's own numbers never go to the AI.**
  - The ledger's answer has two parts: `group` (the moments everyone sees) and `you` (the viewer's share and count).
  - Only `group` is sent to the model and hashed for the 24-hour cache, so everyone in the group sees the same words, and reopening costs nothing.
  - Why: one shared cache, and a person's own spending never reaches Gemini.
  - What it costs: "Your bit" is the one moment without an AI-written line.
- **Wrapped has its own hourly limit: 20 per person**, in its own limiter like each AI feature today.
  - Ask Kitty keeps its 15, so flicking through date ranges can't use up someone's questions.
  - When the limit is hit, the built-in lines are used, exactly as when the AI is down.
- **The built-in lines live in `@kitty/core`.** Both apps use them when the AI service can't be reached at all, and the AI service mirrors the same wording for its own fallback. A shared test fixture keeps the two in step, as the repo already does for money text.
- **The card route stays outside `/api`** (that prefix goes to the ledger), at `/wrapped/card` on the web app. It needs no session, and its per-IP limit uses the client address the web app already trusts.

## Left to the builder

- The exact look of the moments and the card, within each app's existing style. The card is 1080×1350 (portrait, suits WhatsApp status and chats).
- The prompt wording, and the validation of the AI's output (length, no digits that aren't in the facts, plain text).
- How the busiest day breaks ties (earliest date), and what "the banker" shows when two people paid the same.
- Tests:
  - ledger facts, with fixed data;
  - AI fallback and caching;
  - card route caps;
  - app screens, including empty, AI down, and offline on Android.
