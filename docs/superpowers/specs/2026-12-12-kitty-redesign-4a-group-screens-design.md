# Kitty redesign, piece 4a: the group screens in the app (design)

Agreed with the owner on 2026-12-12 over clickable mockups, kept in `docs/design/group-screens/` (open them in a browser):
`1-scrolling-and-stamp.html`, `2-other-screens.html`, `3-cats-and-coin.html`. Where they differ, the later file wins, and this
document wins over all of them. The Tell Kitty panel, editing, repeating expenses and New group have no mockup; they follow the
words below.

Piece 4 takes the new look to everything that doesn't have it yet. The owner agreed to do it in three parts, each with its
own design, plan and PR: **(a) the group screens in the app, this one**; (b) the fun and small screens in the app (the table,
Who pays?, Wrapped, invites, settings, signed out); (c) the website. Onboarding comes after all of it.

- **Why:** Home, Personal and sign-in have the new look, but opening a group drops people back into the old app: grey boxes,
  emoji icons, and the balance shown twice. The group is where people spend most of their time.
- **What the owner asked for, in their words:**
  - "it runs into the problem of we using the same thing everywhere": the cat peeking over a box stays on Home.
  - "I like the tail being there, but also like the idea of the paw stamping once you settle someone."
  - "I also really like the UI with the custom colour on top."
  - "scrolling isnt satisfying enough on the overview, and the tail leaves a lot of open space."
  - "Maybe something to happen as you add an expense", and "something different for youre owed you owe and nothing to split".
- **Vibe rule, unchanged:** playful in the frame, plain and exact in the figures.

## Goals

- **One clear answer** at the top of a group: what you owe or are owed, once, with one button to act on it.
- **Each group has its own colour** across the top of its screens and in the groups lists.
- **The cat does something different in each situation:** hides when you owe, holds out a paw when you're owed, sits in a box
  when there's nothing yet, sleeps when it's square, and stamps a payment as paid.
- **Scrolling feels good:** the amount shrinks into the top bar, the cat ducks away, and the bottom bar folds up.
- **Saving an expense is a small moment:** the amount drops to the cat as a coin, and the balance changes.
- **Add an expense, Settle up, People and Activity** in the new look, with nothing they do today lost.

## Non-goals

- Parts (b) and (c). The table, Who pays? and Wrapped keep their current screens and plain header; only the buttons that open
  them change. On the website, only the Activity wording changes (§7), because the two share it.
- Choosing a group's colour. It would need the server; the colour is automatic.
- Any server or API change. Any new library. Haptics or sound. A new APK release.

## Anti-goals: it fails, even if it works, if

- a wrong or in-between figure is ever shown (no counting up or down), or the cat ever covers a figure;
- the coin or the stamp plays for something that didn't save;
- anything loops near money, or anything moves when the phone's "remove animations" setting is on;
- an animation makes people wait: they can tap and scroll while it plays;
- two different currencies are added together;
- in dark mode a darkened orange or brown appears.

## Constraints

- Expo 58, React Native 0.88, expo-router, `react-native-svg`, React Native's own `Animated`. Nothing new to install.
- Light and dark mode through `theme.ts`; Plus Jakarta Sans; money in tabular figures.
- The Overview works offline from its saved copy, and expenses added offline queue on the phone, both as today.
- Every figure comes from the API as it is today: `/balances`, `/expenses`, `/settlements`, `/open-items`, `/activity`,
  `/recurring`, `/table-sessions`.
- Red-green tests in `apps/mobile/test`. Existing tests whose words or layout change are updated, not deleted, so what they
  protect stays covered.

## Approaches

**The look.** The owner saw these as mockups:
1. *A, the cat peeking over the balance card:* liked for its single clear answer, rejected because it repeats Home.
2. *D, the tail / E, the paw stamp / F, the group's own colour:* each liked for a different part.
3. **Chosen: the mix.** F's colour on every group screen, D's tail on the Overview, E's stamp on Settle up. Then the poses for
   the other situations and the coin, added at the owner's request.

**How the scrolling is built** (Claude's call):
1. **Chosen: React Native's `Animated`, driven by the scroll position.** Already used for Home's coin, and nothing to install.
   Anything that tracks the finger uses only movement, scale and opacity, so it can run on the native driver and stay smooth.
2. *Reanimated:* smoother for complex gestures, but a new native dependency for an effect that doesn't need it.
3. *A collapsing-header library:* another dependency, and none does the cat or the folding bottom bar.

**The new cat art** (Claude's call):
1. **Chosen: drawn in the Blender scripts and exported**, like every other pose, so one source makes all the art.
2. *Copying the mockup's hand-typed shapes into the app:* quicker, but a second source of truth, and the owner has rejected
   hand-typed cats before.

## Design

### 1. The group's colour

| Name | Light band | Dark band | Light accent | Dark accent |
|---|---|---|---|---|
| sky | `#e0f2fe` | `#0c2d44` | `#0369a1` | `#7dd3fc` |
| violet | `#ede9fe` | `#2c1f57` | `#6d28d9` | `#c4b5fd` |
| pink | `#fce7f3` | `#451a36` | `#be185d` | `#f9a8d4` |
| indigo | `#e0e7ff` | `#1f2960` | `#4338ca` | `#a5b4fc` |
| teal | `#d3f4f1` | `#0b3a3a` | `#0f766e` | `#5eead4` |

- **Picked from the group's id**, so everyone in the group sees the same colour and it never changes. No red, green or orange:
  those already mean owing, owed and "press me".
- **Where:** the band across the top of every screen in this design, running up behind the phone's status bar; and the group's
  letter tile in the Groups tab and in Home's top groups (accent letter on the band colour).
- **Money on a light band** uses the usual red, but a darker green, `#166534`. The usual green is too faint there at small
  sizes. Dark mode uses the usual red and green. All text on a band reaches 4.5:1.

### 2. The top of every group tab

- **Title bar:** back arrow, the group's name (one line, shortened if long), and the members' faces, small and overlapping, at
  the right. Up to four faces, then "+3". The faces are decoration; People has the list.
- **The four tabs** (Overview, Settle up, People, Activity) sit under it, behaving as today, including being off when offline.
- Title bar and tabs are on the group's colour. Moving between tabs leaves them in place: no flash, no slide.
- Settle up, People and Activity have no cat or amount in the band, and the title bar stays pinned as they scroll.

### 3. Overview

```
  ← Cape Town trip            (T)(S)(L)(S)
 [Overview]  Settle up   People   Activity
  You owe Sipho                      ___
  R 510,00                          (_  \   <- the tail
 ┌───────────────────────────────────/  /─┐
 │ [            Settle up               ] │
 │ (L) Lerato owes Sipho         R 790,00 │
 │ (S) Sam owes Sipho          R 2 050,00 │
 └────────────────────────────────────────┘
   ( At the table ) ( Who pays? ) ( Wrapped )
  Today
 ┌────────────────────────────────────────┐
 │ [#] Groceries               Your share │
 │     You paid R 640,00         R 160,00 │
 └────────────────────────────────────────┘
 [ petrol R600 with Sam…            ]  [ + ]
```

**The answer and the cat.** My own net, as `/balances` gives it:

| Situation | Words | Cat |
|---|---|---|
| I owe | "You owe Sipho" when it's one person, otherwise "You owe" | The tail, curled, coming out from behind the card |
| I'm owed | "You're owed", and under the amount "from Sam" or "from 3 people" | A raised paw, held out |
| I owe in one currency and am owed in another | "You owe R 510,00" and "You're owed € 20,00", a line each | The tail |
| I'm square, others aren't | "You're square" | Asleep |
| Everyone's square, and there are expenses | "Everyone's square" | Asleep |
| No expenses yet, nothing owed | "Nothing to split yet" | In an open cardboard box, only its ears showing |

- The people named are the ones the simplest payments have me paying or being paid by.
- **More than one currency:** the group's main currency is the big amount when I have a balance in it, otherwise the first one I
  have. The rest go on the quiet line: "and € 20,00".
- **Long amounts** shrink to stay on one line and clear of the cat, down to 24 px. Past that, the cat is left out.
- The cat stands still; it only moves for scrolling (§4) and saving (§5).
- A screen reader hears one sentence, as today: "Your balance: you owe R 510,00".

**The card under it.**
- **"Settle up"** opens that tab. It shows when I owe or am owed. Offline it's off, with "Needs a connection".
- **Who owes whom:** the simplest payments, one row each, mine first: "You owe Lerato", "Sam owes you", "Lerato owes Sipho". If my
  only payment is already the headline ("You owe Sipho R 510,00"), it isn't repeated. Up to four rows, then "and 3 more",
  which shows the rest in place (so it works offline too).
- **When everyone's square:** "Nobody owes anybody anything."
- **When there's nothing yet:** "Add the first expense" (main button) and "Invite people" (opens People; off when offline).

This replaces both of today's balance boxes. The "About ZAR in total" figures move to Settle up (§6).

**Below the card, in order:**
1. The offline note, as today.
2. **Waiting to sync**, as today.
3. **Three round buttons with drawn icons** instead of emoji: At the table, Who pays?, Wrapped. Off when offline, as today.
4. **Bills being split**, when there are any, as rows in a card, each saying as today whether it's open or locked, and "you're
   hosting" or "tap what you had".
5. **Repeating**, when there are any, as rows in a card, each with its schedule in words, as today.
6. **The expenses by day:** "Today", "Yesterday", then the date. Each day is one card. A row has the category's icon, what it
   was, "You paid R 640,00" (or "Lerato paid…", "2 people paid…"), and on the right "Your share" over the amount, or "Not
   involved". An expense in another currency shows both amounts, as today. Tapping opens it.
7. **"Older expenses"** loads more, as today. A day split across two loads is still one card.

**The bottom bar.** A box reading "petrol R600 with Sam…" and an orange **+** that opens Add an expense.
- **Tapping the box** raises a panel, "Tell Kitty", above the keyboard, holding today's typing box and everything that comes with
  it: the notice about what's sent to the AI, questions and answers, the card to check before saving, and New conversation.
- **Closing the panel** (the ×, the phone's back button, or tapping outside) keeps what was typed and the conversation until the
  person leaves the group.
- **Saving an expense in it** closes the panel and plays §5. A recorded payment or a sent reminder stays in the panel with its
  message, and the balances behind it refresh, as today.
- **Offline,** the box is off and says "Needs a connection"; **+** still works.

Pull to refresh works as today.

### 4. Scrolling the Overview

The owner tried this in a mockup and approved it.
- **The title bar stays pinned.** The tabs and the big amount scroll away under it.
- **As the big amount passes under the bar,** it appears small at the right of the bar, in its colour, and the faces fade out to
  make room. When I'm square, it says "Square"; when there's nothing yet, nothing appears. With two currencies it shows the big one.
- **The cat ducks down behind the card** as the page moves, and comes back up when it returns.
- **The day headings stick** just under the bar until the next day pushes them away.
- **The bottom bar folds** into a round **+** when scrolling down, and comes back when scrolling up or at the top. It always
  finishes open or folded, never half-way. On a page too short to scroll it stays open.
- All of it follows the finger and reverses exactly.
- **"Remove animations" on:** the cat stays where it is and scrolls with the page, the small amount appears without sliding, and
  the bottom bar stays open.

### 5. Saving an expense: the coin

"Kitty" is also a shared pot of money, so the money goes to the cat. It plays when someone lands on the Overview having just
saved a new one-off expense, from the form or by telling Kitty, in the group or from Home.

1. The Overview is at the top, so the cat is in view.
2. A coin with the expense's full amount appears, arcs over to the cat and shrinks into it.
3. The cat reacts: the tail flicks, the paw catches, the sleeping cat lifts one ear, the cat in the box pops up to look.
4. The old balance fades into the new one, with the new rows in the card. If the situation changed (say, from owing to owed),
   the cat ducks down and the next one comes up.
5. The new expense's row lights up in the group's colour and fades. If it's dated earlier, it lights up where it belongs; nothing
   scrolls to it.

- **About 1 second** from coin to cat, 2 in all. It plays once and never again for that expense. Scrolling away ends it at once,
  on the final state.
- **The new balance isn't here yet?** The old one stays until it arrives, then fades over. **Already loaded** (arriving from
  Home)? The coin drops and the figure stays as it is.
- **Saved offline:** the coin drops and the cat reacts, the balance doesn't change, and the row lights up in "Waiting to sync"
  with "Saved. It'll sync when you're back online." This replaces today's pop-up, which would cover the coin.
- **No coin for** editing or deleting an expense, setting up a repeating one, recording a payment, or a bill split at the table.
- **"Remove animations" on:** no coin and no reaction. The figures are simply the new ones, and the row is lit, then not.
- **Screen readers** hear "Saved." and then the new balance. The coin is hidden from them.

### 6. Settle up

```
 ┌──────────────────────────────────────┐
 │ (T) ──> (S)            You pay Sipho │
 │                             R 510,00 │
 │ [ PayShap 082 555 0148          ⧉ ]  │
 │ What it covers ›                     │
 │ [            Mark as paid          ] │
 └──────────────────────────────────────┘
```

- The line at the top stays: "The fewest payments that settle everyone. Pay outside Kitty, then mark it as paid."
- **A card per payment,** in today's order: mine, then ones owed to me, then everyone else's. Faces with an arrow, the words, the
  amount. "Mark as paid" is orange on payments I make and outlined on the rest.
- **Everything on today's card stays:** payment details with copy, or "Sipho hasn't added payment details yet."; What it covers;
  for other currencies the rate, "Pay in ZAR instead" and the rate box; and "Remind Sam" (once per person) on payments to me.
- **"About ZAR in total"** moves here from the Overview, unchanged, under the payments.

**The stamp.**
1. "Mark as paid" saves, with the button showing it's busy.
2. **Only once it's saved,** a paw comes down on the card and lifts, leaving a green "Paid" stamp. It never covers the amount.
3. The card folds away, and the payment appears at the top of **Paid**.
4. If that was the last one, a big green **"All square"** stamp with a paw print lands where the cards were, over "Nobody owes
   anybody anything."

- About 1.5 seconds. Other cards can be used meanwhile, and one that's half filled in keeps what was typed.
- If it fails, the error shows on the card as today, and there's no paw.
- **"Remove animations" on:** the stamp is just there for a moment, then the list updates.
- Screen readers hear "Payment recorded."
- Opening Settle up when it's already square shows the "All square" stamp, still. A group with no expenses yet shows "Nothing to
  settle yet." and no stamp.

**Paid** (today's "Recent payments", the latest 20): a green paw print, "Sam paid Sipho", the date, and the amount. Tapping a row
opens it to show what it was for and **Delete**, with today's question before deleting and "Payment deleted." after.

### 7. People and Activity

**People.**
- One card listing everyone: face, name, and "You", "On Kitty" or "Not on Kitty yet". Someone not on Kitty yet has **Invite**.
- Two buttons: **"Invite someone"** (today's one-time link, then the phone's share sheet) and **"Add by name"** (opens a name box in
  place). Under them: "Add people who aren't on Kitty by name. They can join later and take over everything recorded for them."
- **"Invite link ready"** appears at the top after making a link, as today, with Copy and Share.
- **"How people see you here":** my name in this group and how people pay me back, each with a pen that opens it for editing in
  place, with Save and Cancel, and "Saved." after. Today's note stays: "Only people in this group can see this. Kitty never moves money."

**Activity.**
- Grouped by day, like the expenses, with the time on each line. Each line has the person's face with a small icon for what
  happened; a payment has the green paw print.
- **The wording becomes everyday English.** It lives in `packages/core` and the website uses the same sentences, so both change:

| What happened | Today | New |
|---|---|---|
| Expense added | You created expense "Petrol" (R 600,00) | You added Petrol, R 600,00 |
| Added by a repeat | Zee created expense "Rent" (…), added automatically | Rent, R 12 000,00, was added automatically |
| Expense edited / deleted | Zee updated / deleted expense "Petrol" (…) | Zee changed / deleted Petrol, R 600,00 |
| Payment I made | You created a payment (R 510,00) | You paid Sipho R 510,00 |
| Payment recorded by someone else | You created a payment (R 790,00) | Lerato paid Sipho R 790,00 (recorded by you) |
| Payment deleted | Zee deleted a payment (…) | Zee deleted a payment: Sam paid Sipho R 510,00 |
| Joined | Sam joined the group | Sam joined the group |
| Person added | You created Gran | You added Gran |
| Person renamed / other details | Zee updated Sam | Zee renamed Gran to Granny / Zee updated their details |
| Repeat set up / changed / stopped | Zee created / updated / deleted repeating expense "Rent" (…) | Zee set up / changed / stopped the repeating expense Rent, R 12 000,00 |
| Group started / renamed | You created / updated the group "Flat" | You started the group / You renamed the group to Flat |
| Who pays? | Roulette (equal): Lerato pays. Spun by Sam | Who pays? Lerato pays. Spun by Sam |
| Invite link made | Zee created invite | Zee made an invite link |
| Bill started at the table | Zee created table_session | Zee started splitting a bill: Dinner |
| Bill cancelled | Zee updated table_session | Zee cancelled a bill being split |
| Any other step of a bill at the table | Zee updated table_session | Not shown |

- A payment's two people come from the member ids saved with it. If one can't be found, it falls back to "a payment, R 510,00".
- Who pays? keeps its second line: who was in it, or each person's chances when they weren't equal.
- The in-between steps of a table bill (items, charges, scans, locking, matching guests) are hidden, because they say nothing to a
  reader and the finished bill appears as an expense.
- Anything Kitty doesn't know yet still shows a sentence, as today.

### 8. Adding and editing an expense

```
  ×  Add an expense
  R 640,00                        [ ZAR v ]
 ┌────────────────────────────────────────┐
 │ [#]  What was it for?                  │
 └────────────────────────────────────────┘
  Paid by   (T) You   (S) Sipho   (L) Lerato
  Split
 ┌────────────────────────────────────────┐
 │ [Equally]  Amounts   Percent   Shares  │
 │ (T) You                   R 160,00 [x] │
 │ (S) Sipho                 R 160,00 [x] │
 └────────────────────────────────────────┘
 │ Date       Today                     › │
 │ Category   Groceries                 › │
 │ Repeat     Doesn't repeat            › │
 [        Save expense · R 640,00        ]
```

- **The amount comes first,** large, on the group's colour, with the currency beside it. On a new expense the keyboard is open on
  it. It shows exactly what's typed, and shrinks to fit. A saved amount opens written like everywhere else: "640,00"
  (in the app only; the form code it starts from is shared with the website, which keeps "640.00" until part (c)).
- **What was it for?** next, with the chosen category's icon.
- **Paid by:** the members as faces with names, one chosen.
- **Split:** the four ways as tabs. Each person has a face, a name, their share, and a tick. Amounts, Percent and Shares add a box
  to type in.
- **Date, Category and Repeat** are rows showing what's chosen. Tapping one opens its choices in place; the date opens the phone's
  date picker. A repeat also offers its optional end date, as today. This replaces "More options".
- **Another currency:** the rate, the converted amount and the rate box appear under the amount, as today.
- **Save stays at the bottom,** with the amount on it, and any problem just above it in today's words.
- **Editing** is the same form with "Save changes", and "Delete expense" at the end with today's question. A bill split at the
  table still can't be edited here, only deleted, with today's explanation.
- **A repeating expense** is the same form with its Pause or Resume and "Stop repeating", and today's explanations.
- No cat on any of these: they're for getting something done.
- **New group** gets the same top, with the name large on the colour the new group will have.

### 9. The art

Four new pieces, drawn in `docs/design/mascot/` from the cat's own parts and colours, and exported with the others: **the tail**,
**the raised paw** (pads showing), **the stamping paw** (seen from above) and **the box** (with the existing head inside, on its own
layer so it can pop up). The sleeping cat exists; its ear becomes its own layer. The owner sees renders of all four, next to the
mockups, before they're used in a screen. The tail comes first, because the scrolling trial needs it. The paw print, the stamps and the coin are drawn by the app.

## Left to the builder

- File and component split, how the pinned bar and the sticky headings are built, and whether the native header is replaced or hidden.
- How the Overview is told that an expense was just saved.
- Exact easings and timings within the totals above, and the scroll distances.
- The drawn icons: one for each of the nine categories, the three round buttons and the activity badges, in the tab bar's style.
- The order of work, except that **the tail and the Overview's scrolling come first**, for the owner to try on the emulator before the rest.

## Calls Claude made (the owner didn't decide these)

- **"You're square" while others still owe** shows the sleeping cat. The mockup had the tail, before it came to mean "you owe".
- **Owing in one currency and owed in another** shows the tail.
- **Each person's own total** ("Sam gets back R 50,00") is gone; who owes whom, below the headline, replaces it.
- **"About ZAR in total"** moves to Settle up, so it can't be seen offline any more.
- **Activity hides the in-between steps of a table bill**, on the website too. Today they read "Zee updated table_session".
- **The typing box opens a panel,** because answers and the check-before-saving card need room. The mockups only showed the box closed.
- **The offline pop-up** becomes a line in "Waiting to sync".
- **Up to four debts** on the card, then "and 3 more".
- **Delete on a paid payment** sits behind a tap on its row.
- **New group** wears the group's colour from the start.
- **The darker green** on light bands.
- **The new wording in Activity** also changes the website.
- **No coin for a bill split at the table**; that screen is part (b).
- **One PR** for all of it.

## Done when

- Tests pass for: the colour from an id; every situation in §3's table, including mixed currencies and long amounts; the rows on the
  card; expenses by day across two loads; the coin playing once, only after a save, not when editing, offline, and with animations
  removed; the stamp only after a save and not on failure; a half-filled payment card surviving another being paid; every line of
  §7's wording table; the expense form's problems, rates, repeats, edit and delete. All existing mobile, web and core tests pass.
- On the Android emulator, in light and dark mode: every screen here compared with the mockups; scrolling smooth up and down with 60
  expenses; the coin and the stamp watched with animations on and removed; large text in the phone's settings doesn't cut off a
  figure; offline from the saved copy; links into a group, a draft and a notification still open.
- The owner has tried it on the emulator.
