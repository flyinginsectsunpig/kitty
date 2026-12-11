# Kitty redesign, piece 2: the Personal tab (design)

Agreed with the owner on 2026-12-11. Builds on piece 1 (`2026-12-02-kitty-redesign-1-home-design.md`).

- **Why:** money split with friends is small next to rent and bills. People open a money app wanting to know "judging
  from what I earn, how much do I actually have left?" Kitty should show everything you owe, friends and bills, in one
  place. This is **not** a spending budget: no logging every purchase, no AI savings tips.
- **The month runs payday to payday.** The default payday is the 1st, so for most people it is simply the calendar
  month; anyone paid on, say, the 25th sets it once.
- **Bills:** monthly or one-off. Each has an expected amount; a bill whose amount varies (electricity) gets its actual
  amount confirmed when it's ticked paid.
- **Bills count on the coin's "You owe" side.** The owing limit counts everything you owe by default, with one switch
  to count friends only. The owner's rule: "adding more obfuscations goes against the point of the app".
- **Stored on Kitty's server** (approach A below), private to the person.

## Goals

- **A Personal tab** between Groups and Me: Home, Groups, Personal, Me (the owner's original sketch).
- **Bills:**
  - add, edit and delete them;
  - tick one paid for the current period, and untick it;
  - when it's a "varies" bill, confirm or correct the actual amount while ticking.
- **Your pay:** a monthly amount and a payday (1–31, default the 1st).
  - It's asked for once, after your first bill: a skippable card on the Personal tab.
  - It can be edited from the Personal tab.
- **The coin uses bills and pay:**
  - **"You owe"** includes this period's unpaid bills.
  - **"Left of your pay"** becomes the coin's front once pay is set.
- **Works offline for reading**, like Home: the tab opens from the last copy.

## Non-goals

- Spending tracking, budgets by category, receipts, AI savings suggestions.
- Reminders or notifications before a bill is due.
- Bills in Ask Kitty, the plain-language box, or the MCP server. Bills stay out of everything AI-facing.
- Web (piece 4). Splitting a bill with a group (that's a group expense).
- Bills in a currency other than the main one; converting anything.
- Yearly, weekly or "every N months" bills; several paydays a month; variable pay per month.

## Anti-goals: it fails, even if it works, if

- anyone but the owner can see or change their bills or pay;
- "left of your pay" is quietly wrong: a bill counted in the wrong period, counted twice, or a paid amount ignored;
- it adds knobs a person must understand before it's useful (the tab must make sense with one bill and no pay set);
- the number on the coin needs a tap to appear (piece 1's rule still holds).

## Constraints

- Ledger: .NET, EF Core with Postgres migrations, minimal-API endpoints, the committed OpenAPI contract
  (`services/ledger/openapi/ledger.json`, guarded by the `contract-drift` check) and the generated TypeScript client
  (`packages/api-client`, `pnpm generate`).
- No new dependencies. No pulse or Kafka: nothing runs on a schedule, because a period is worked out when it's read.
- Integration tests use Testcontainers (Docker). Mobile tests use Jest, red-green, as the repo does.
- **The branch is cut from piece 1's branch** (`claude/homepage-empty-state-5c2c57`, PR #96). Its PR targets that branch
  until #96 merges, then `main`.

## Approaches

**Where bills live** (the owner chose A):
1. **A, on Kitty's server, private to the person (chosen).** New per-user tables and `/me/...` endpoints. Bills survive a
   new phone, web can show them later, and they're backed up. It's the most work, but it follows the ledger's usual
   pattern.
2. **B, on the phone only**, like piece 1's owing limit. Quickest, but a reinstall or new phone wipes them silently,
   and in a money app that's the fastest way to lose trust.
3. **C, a hidden one-person group** reusing group and recurring expenses. Ruled out: bills aren't shared expenses, and
   they'd leak into balances, Wrapped and the AI.

## Design

### 1. Pay period

- **The period** runs from payday to the day before the next payday.
  - Payday 29–31 means the last day of a shorter month (the recurring-expenses rule).
  - Payday 1 (the default) gives calendar months.
- **"Today" is the phone's local date**, sent with the request. The server never guesses a time zone.
- **Before pay is set,** the period is the calendar month (payday 1).

### 2. Bills

- **A bill has:**
  - a name (1–100 characters);
  - an expected amount (> 0) in the main currency at the time it's created. The app sends that currency: only it knows
    the main currency, worked out from the groups;
  - a "varies" flag;
  - a timing: **monthly** on a day of the month (1–31, same last-day rule), or **once** on a date.
- **Which bills a period holds:**
  - a monthly bill appears once per period, due on its day within the period;
  - a one-off bill appears only in the period containing its date.
- **Paid** is recorded per bill per due date (the occurrence), with the actual amount, so changing payday never orphans a
  tick:
  - the expected amount unless the person corrects it;
  - for a "varies" bill, the person is asked when ticking.
  - Unticking removes that record.
- **A new period** starts every monthly bill unpaid again, with no job and no copying, because periods are worked out on
  read. An unpaid bill from an earlier period doesn't carry over.
- **Editing a bill's amount or day** changes it from the current period on. Past periods keep their paid amounts.
- **Deleting a bill** removes it from now on. It can be soft-deleted, so past paid records stay consistent.
- **Order on the tab:** unpaid bills first, by due date, then paid ones.

### 3. Pay

- **Your pay:** one monthly amount (> 0) in the main currency (sent by the app), plus the payday. Both are optional.
- **The prompt:** after the first bill is added, the Personal tab shows a card:
  - "Add your monthly pay to see what's left";
  - an amount and a payday (defaulting to the 1st);
  - Save, or "Not now".
- **"Not now"** hides the card on this phone; the "Your pay" row still offers it.

### 4. The coin (Home), extended

**Totals:**
- **Friends:** what you owe friends in the main currency, as in piece 1.
- **Bills:** this period's unpaid bills, in the main currency, using expected amounts.
- **"You owe"** = friends + unpaid bills. Its line splits them: "R367 friends · R6,800 bills".
  - With no bills, the line is piece 1's.
  - With no friends' debt, it says "R6,800 in bills".

**Pay not set:** the coin works as in piece 1 (owe and owed), with bills included in "You owe".

**Pay set:**
- **The front is "Left of your pay":** pay − all of this period's bills (actual amount where paid, expected amount
  otherwise) − what you owe friends.
  - **Ring:** green, filled to left ÷ pay.
  - **Line:** "of R18,000 · until 24 Dec" (the period's last day).
  - **Below zero:** "R1,200 over your pay" in the owes colour, with a full red ring.
- **The back is the breakdown face:** "You owe R7,167", with the line "R367 friends · R6,800 bills · you're owed R520".
  That's piece 1's "show the breakdown when tapped", as agreed.

**The owing limit:**
- By default the limit counts the full "You owe" figure, bills included.
- The limit screen gains one switch, "Count bills toward my limit" (default on). Turning it off counts friends only.
- The switch is stored on the phone with the limit.

**Main currency:** as in piece 1. Bills in another currency (after the main currency changed) are left out of the coin,
and the Personal tab marks them.

### 5. The Personal tab

```
Personal                       25 Nov – 24 Dec
Your pay   R18,000 on the 25th          Edit
──────────────────────────────────────────────
○ Rent          R6,000   due 1 Dec
○ Electricity  ~R800     due 5 Dec
● Netflix       R199     paid 12 Dec
──────────────────────────────────────────────
Bills this period R6,999 · still to pay R6,800
[ + Add a bill ]
```

- **Tap a row** to edit the bill. Tap its circle to tick it paid; for a "varies" bill, that asks for the actual amount
  (pre-filled with the estimate).
- **"~"** marks an estimate that hasn't been confirmed yet.
- **Empty state:** the sleeping cat (piece 1's pose), "Add your first bill", and one line: "Rent, electricity,
  subscriptions: what you pay each month, so Kitty can show what's left of your pay." Then "Add a bill".
- **Add or edit bill screen:**
  - name;
  - amount;
  - "Amount changes each month";
  - "Repeats monthly" or "Just once";
  - the day of the month, or the date.
- **Offline:** the tab opens from its last copy with the offline note. Adding, editing and ticking say "Needs a
  connection", as "New group" does.

### 6. Server

- **Tables** (names and shapes are the builder's):
  - per-user pay settings (pay amount, currency, payday);
  - bills (owner, name, expected amount, currency, varies, timing, created, deleted);
  - bill payments (bill, due date, actual amount, paid at; unique per bill and due date).
- **Endpoints, all under `/me`, owner-only** (another user's bill id is a 404):
  - read the current period, given the phone's date: the period, the pay, and each bill's due date, paid state and
    amounts;
  - create, update and delete a bill;
  - tick paid with an actual amount, and untick;
  - set and clear the pay.
  - Creating uses the existing Idempotency-Key pattern.
- **Validation:**
  - amounts > 0 and within the existing maximum;
  - day 1–31;
  - a one-off date not more than a year away;
  - name 1–100 characters.
- **The contract:** regenerate `ledger.json` and the TypeScript client in the same change.

## Left to the builder

- Table, column, DTO and endpoint names and shapes, within §6.
- Whether period maths lives in the server only, or is shared with a tested client helper. The server stays the source
  of truth.
- Component split and route names in the app, and the exact copy beyond what's quoted above.
- The test list, within: period boundaries (payday 1, 25 and 31 across February), monthly and one-off placement, paid
  with an actual amount, edits not touching past periods, owner-only access, idempotent create, and the coin's totals
  (owe with bills, "left" including paid actuals, over pay, the limit switch). Also the empty state and offline read.

## Calls Claude made (the owner didn't decide these)

- **Visibility:** bills are private and kept out of everything AI-facing.
- **Currency:** bills are in the main currency only, with no reminders for now.
- **Order on the tab:** unpaid first, then paid.
- **"Left of your pay"** counts paid bills at their actual amount and unpaid ones at their estimate.
- **The pay prompt** appears after the first bill, and "Not now" is remembered on the phone.
- **The coin's back when pay is set** is a "You owe" breakdown face that also mentions what you're owed.
- **Tab order:** Personal sits between Groups and Me.
- **"Today"** comes from the phone; the server takes no time zones.
- **Edits apply from the current period on;** deletes are soft.
- **Paid ticks are keyed by due date,** not by period, so changing payday keeps them.
- **The app sends the currency** for bills and pay (the server can't know the main currency).
- **No carry-over:** an unpaid bill from an earlier period doesn't carry into the next.
