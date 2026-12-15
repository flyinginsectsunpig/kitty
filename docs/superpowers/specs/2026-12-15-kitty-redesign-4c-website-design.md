# Kitty redesign, piece 4c: the website (design)

Agreed with the owner over clickable mockups between 2026-12-14 and 2026-12-15, kept in `docs/design/website/` (open them in a
browser). **`7-every-page.html` is the one to follow.** Its dark bar switches pages, and the orange buttons in it play what other people
do. Files 1 to 6 are earlier versions. This document wins over all of them.

Piece 4 takes the new look to everything that didn't have it: (a) the group screens in the app, done; (b) the fun and small screens
in the app, done; **(c) the website, this one, and the last part**. Onboarding comes after it.

- **Why:** the app has the new look and the website doesn't. Friends who scan a bill's code have no app, so the website is often the
  first Kitty they see.
- **What the owner asked for, in their words:**
  - "I like the table because without the table it looks there is too much open space."
  - "everything is categorized and then it confuses the user when tyou can change the category, but then there are more than one
    category on the screen at once."
  - On the cat: "it is out of place", and then "What could be kinda cool is that the cat becomes kind of a dealer."
  - "Cant the cat dealer do more like when you settle or someone else settles etc."
  - On the list of groups: "100% under the name."
  - On the seats: "you are able to expand this, as well as moving people you dont owe or dont owe you into the evveryone bubble so you
    see the main poeple first". On the colour: "Should be able to change this".
- **Vibe rule, unchanged:** playful in the frame, plain and exact in the figures.

## Goals

- **A wide screen is put to use.** The left half is a table with the group round it. The right half is where you get things done.
- **One thing at a time on the right:** Expenses, Settle up, People or Activity, never two together.
- **The cat has a job.** It's the dealer at the head of the table: it hands out slips, stamps payments and passes notes.
- **Mouse and keyboard work properly:** click a person for what you can do with them, point at an expense to see who was in on it,
  and a few keys for the things done most.
- **A friend with only a browser** can join a bill, tap what they had and see their share without typing more than a name.
- **On a phone the website looks like the app,** with nothing it does today lost.

## Non-goals

- **Wrapped.** It keeps its current look, on the same page as today.
- Onboarding. Adding Personal (bills, pay, owing limit) to the website. A new APK release.
- Any server change except the group's colour (§2).
- Choosing a colour inside the phone app. The app only learns to show the saved one (§2).
- The sign-in pages. They already have the new look.
- Sound.

## Anti-goals: it fails, even if it works, if

- a wrong or in-between figure is ever shown, or the cat, a slip or a coin ever covers an amount someone is reading;
- a slip, stamp or coin plays for something that didn't save;
- it looks like gambling: no cards, chips, dice or green felt, and the cat never handles money, only paper;
- anything loops near money, or anything moves when the computer is set to reduce motion;
- an animation makes people wait;
- two different currencies are added together;
- someone else's change wipes what a person is typing;
- something can only be done with a mouse, or only by pointing at it;
- in dark mode a darkened orange or brown background appears.

## Constraints

- Next.js 16.5, React 19.3, Tailwind 4.3, next-auth 5 beta, SignalR, `qrcode`, all as installed. **Nothing new to install.** Read
  `apps/web/AGENTS.md` and the guides it points to before writing code.
- **Every address keeps working:** links in emails, notifications, invites, bill codes and AI drafts point at today's addresses, so no
  page moves.
- Light and dark follow the computer's setting, as today. Text reaches 4.5:1. Orange buttons are `#ea580c`. Money is in tabular figures,
  Plus Jakarta Sans, served by the site itself and not from Google.
- **Group pages don't update by themselves today,** only bills do. The ledger has no live channel for groups.
- The invite page only gets the group's name and the spot's name, and a guest's bill doesn't carry a group colour. Both use sky.
- Bills follow the rules written down in 4b: name, payer and currency are fixed once it exists, only the host changes it, a scan fills
  an empty bill by itself, and a guest can't read the bill once it's confirmed or cancelled.
- Red-green tests. Tests whose words or layout change are updated, not deleted. The browser tests in `e2e/` follow the new words.

## Approaches

**The look.** The owner saw these as mockups:
1. *A familiar two-column page* with groups down the side: the easiest to recognise, but the wide screen stays empty.
2. *A permanent list of groups* beside the group: tidy, but another column competing for attention.
3. **Chosen: the table,** with the people round it and a menu beside whoever you click. From 1 it takes plain tabs on the right, one
   category each. From 2 it takes the list of groups, which became a drop-down under the group's name.

**The cat.** Sitting beside the page, then on top of the table (both "out of place"), then **the dealer at the head of the table
(chosen)**, handling only paper.

**Keeping the table in place** (Claude's call):
1. **Chosen: a shared layout for the group's pages.** The four tabs stay separate pages with their own addresses, and the table stays
   on screen while the right side changes, so the cat can react across them.
2. *One page that swaps its contents:* simpler to animate, but it would break the addresses, the back button and opening a tab in a new
   window, or mean rebuilding them.

**Noticing what other people do** (Claude's call):
1. **Chosen: the open tab asks for news every 20 seconds,** and as soon as you come back to it. It uses the activity list the ledger
   already has, which says who did what and for how much. Up to 20 seconds late, and no server work.
2. *A live channel, as bills have:* instant, but a new server feature with its own permissions, for news that is rarely urgent.

**The animations** (Claude's call): the browser's own animation features and CSS. A library would be a new dependency for a handful of
two-second moments.

**The art** (Claude's call): the website uses the app's exported drawings. They move to a shared place so there is one copy.

## Design

### 1. The frame

```
┌───────────────────────────┬────────────────────────────────┐
│ Kitty                     │ [Expenses] Settle up People …  │
│ (C) Cape Town trip v      │ [      + Add an expense    N ] │
│           /\_/\           │  Today                         │
│       .--(     )--.       │  Groceries            R 160,00 │
│   (S)|  You owe    |      │  Petrol               R 200,00 │
│      |  R 1 120,00 | (+2) │  Yesterday                     │
│      | [Settle up] |      │  …                             │
│       '----(T)----'       │                                │
│ [ Tell Kitty…          / ]│                                │
│  Split a bill · Who pays? │                                │
└───────────────────────────┴────────────────────────────────┘
```

- **Wider than 860 px:** the left half is the group's colour with the table on it, and it stays put while the right half scrolls. The
  right half's contents are at most 900 px wide, centred in it. Text and the table grow with the screen up to a limit, so a 27-inch
  screen isn't half empty.
- **860 px and narrower:** the app's layout: the colour across the top, the page's title, then cards. No table, except where this
  document says so.
- **"Kitty" is always top left** and goes to Your groups, or to the front page when signed out.
- **Your initial, top right,** opens a small menu: Your groups, Notifications, Sign out.
- **Messages** ("Expense saved.", errors with no better place) show at the top of the left half, or the top of a phone.

### 2. The group's colour

Five colours, with the same values as the app (4a, §1). Today the colour is worked out from the group's id and can't be changed.

- **Anyone in the group can change it,** as anyone can already rename it. Everyone sees the same colour.
- **Where:** New group; the drop-down under the group's name; on a phone, the bottom of People. Red, green and orange aren't offered,
  because they mean owing, owed and "press me".
- It changes as you click, and goes back with a message if saving fails.
- **A group nobody has chosen a colour for keeps the one it has now.** New group starts on one of the five, already chosen.

**On the server**, the only change there:
- A group gets an optional `colour`: `sky`, `violet`, `pink`, `indigo` or `teal`. Nothing is filled in for existing groups; "none" means
  "work it out from the id, as before".
- Creating a group may include it. Changing a group may include the name, the colour, or both, but not neither. Any other word is refused.
- A group and the list of groups return it.
- The change is in Activity: "Sipho changed the group's colour".
- **Apps already installed keep working:** they send only a name and ignore the new field. They keep showing the old colour.
- **The phone app's code learns to show the saved colour,** so it's right from the next release. No release is made for it.

### 3. The table

**Who sits where.** You're at the bottom. The cat is at the top. The others go round the sides.
- **The people you settle with come first,** biggest amount first. That means the people the simplest payments have you paying or being
  paid by.
- **Everyone else shares one place, "+2 Everyone".** Clicking it gives them all a seat, and "Fewer" folds them away again. If that would
  hide only one person, they simply get a seat.
- **If you're square,** everyone has a seat, up to seven, then the rest fold into "+N".
- **While an expense is being added or edited,** everyone has a seat, because you need to see who's in on it.
- **Never more than fit without touching.** On a small window the rest stay as "+3", which then opens People.
- Each person shows their face, name and their own total: "owes R 2 240,00", "is owed R 4 680,00" or nothing when square.

**The middle** has the answer, with the words and rules of 4a §3, including more than one currency, and one button: **Settle up**, or
**Add the first expense** when there's nothing yet. While adding an expense it shows the total and "R 160,00 each" or "Split 4 ways".

**Clicking a person** opens a small menu beside them. It holds only what applies:
- someone you owe: **Copy payment details**, **I've paid Sipho**;
- someone who owes you: **Remind Sam** (if they have an account), **Sam has paid me**;
- anyone: **Add an expense with Sam**, **Show what Sam paid**; **Invite Gran to Kitty** if they have no account;
- yourself: **Add something you paid**, **Show what you paid**, **Change your details**.

"I've paid Sipho" records the whole payment, as "Mark as paid" does with nothing ticked. If there's more than one payment between you, or
it's in another currency, it opens Settle up at that payment instead, because there's a choice to make. Reminding keeps today's rule of
once a day and today's words.

**Pointing at an expense** in the list shows on the seats who was in on it and their share. It's extra: opening the expense shows the same.

**Below the table:** Tell Kitty's box, then Split a bill, Who pays? and Wrapped. **Tell Kitty** does everything it does today, including the
notice about what's sent to the AI, questions, answers and the card to check before saving. Anything longer than the box opens on the
right, in place of the tab, with a close button.

**The drop-down under the name** lists your groups, each with what you owe or are owed and a tick at this one, then New group, then this
group's colour.

**Keys:** N adds an expense, G opens the groups, / goes to Tell Kitty, Esc closes what's open. They do nothing while you're typing. N and /
are shown on the buttons. Everything can be reached with Tab, and menus work with the arrow keys.

### 4. What the cat does

Each plays once, takes about two seconds, and only **after the server has said it saved**. Nothing waits for it: clicking or typing
goes straight on, and starting something new ends it on the final state.

| What happened | What plays |
|---|---|
| You save an expense | A coin goes from the payer to the cat, and the cat deals each person a slip with their share |
| You record a payment | A slip goes to the cat, its paw stamps it "Paid", a coin goes from the payer to the other person, the slip goes back |
| It was the last payment | The slips come back to the cat, and it falls asleep |
| You remind someone | The cat slides a note with a bell to them, and their seat wobbles |
| The first expense in a group | The cat pops out of its box first |
| Someone else adds an expense or pays | The same, from their seat, with a message: "Sam paid Sipho R 250,00" |

- Before anything is dealt, the middle's words fade out, so a slip never lies over a figure. The new balance appears after.
- The cat's eyes follow what's moving or what you point at. It sleeps only when nobody owes anybody anything, and it's in its box when
  there's nothing yet. Otherwise it's awake and still.
- **Reduce motion on:** none of it moves. The new figures and the message are simply there.
- **Screen readers** hear the message and the new balance. The animation is hidden from them.
- **On a phone** the paw comes down over the card and leaves "Paid", as in the app, and the coin drops to the cat after saving an expense.

**News from others.** While the tab is in view, it asks every 20 seconds, and at once when you come back to it. It stops while the tab is
hidden.
- **One new thing:** the page refreshes and the cat plays it.
- **Something the cat has no moment for** (a rename, a new person): the page refreshes, with Activity's own sentence as the message. Steps
  that Activity hides are ignored.
- **Several:** the page refreshes, with one message, "3 new things in this group".
- **While a form is open or a menu is up:** only the message. The page refreshes when you're done, and what you typed is never touched.
- Your own changes from another tab or phone refresh the page without a message.
- If asking fails, nothing is said, and it tries again at the next turn.

### 5. Expenses

- **Add an expense** runs across the top, then bills being split, then the expenses by day as in 4a §3: icon, name, who paid, your share
  or "Not involved", and both amounts for another currency. **Older expenses** loads more below. **Repeating** is at the end.
- **Adding or editing** takes the list's place on the right. It has its own address, so Back works.

**The form**, the same for a new expense, editing, repeating, and one an AI assistant filled in:
- The amount first, large. Then what it was for, and Paid by as faces.
- **Split equally, with each person's share shown.** Click a share to change it, and the rest level out over the people you haven't
  changed. **Make it equal again** undoes that. A tick takes someone out.
- **Or split by percent or shares** opens those two with − and +. The four ways to split are the same as today's; only how you get to them
  changes.
- **Date, Category, Repeat and Currency** are lines showing what's chosen, with **Change**. Another currency shows the rate, the converted
  amount and the rate box, as today.
- **Any problem shows in red just above Save,** in today's words: "R 20,00 still to split". Save stays off until it's right.
- **Saved amounts open as "640,00"** instead of today's "640.00", as in the app.
- **Editing** has Delete, which asks first. A bill split by items can still only be deleted, with today's explanation.
- **Repeating** has Pause or Resume and Stop repeating, and today's explanations about its date.
- **From an AI link:** "Check and save" and "Your AI assistant filled this in. Nothing is saved until you press Save."

### 6. Settle up

- The payments, as cards: yours first and full width, then the rest two to a row. On a phone, one to a row.
- **Everything on today's card stays:** payment details with Copy, or "Sipho hasn't added payment details yet."; What it covers, with
  ticks; the rate fields for another currency; Remind, once per person; Mark as paid, orange only on yours.
- Under them, "About ZAR in total" when there's more than one currency, then **Paid**, the latest 20, each with Delete, which asks first.
- **Square:** the green "All square" stamp and "Nobody owes anybody anything." No expenses yet: "Nothing to settle yet."

### 7. People and Activity

- **People:** add someone by name, or make an invite link. Then everyone, with their payment details or "No payment details yet", and
  **Invite** for those not on Kitty. Your own row has **Change**, which opens your name here and how people pay you, in place.
- **Activity:** by day, with a face and the time on each line, in today's words. Pointing at a line makes the cat look at that person.

### 8. Your groups and New group

- **Your groups:** "You owe" and "You're owed" at the top, one amount per currency, and Tell Kitty beside them. Then each group is a small
  table in its colour, with its people round it and your balance in the middle. Clicking it opens the group.
- The list of groups only says how many people are in each, so the faces come from loading each group. If one can't be loaded, its seats
  are plain and the balance still shows.
- **One cat,** at the group where you owe the most, or if you owe nothing, where you're owed the most. If everything is square, it's asleep
  at the first group. With several currencies it compares amounts only within the currency most of your groups use.
- The last tile is **New group**. On a phone it's a plain list, as in the app. With no groups, the cat's in its box: "No groups yet".
- **New group:** name, colour, who's in it, and main currency. The name appears on the table as you type, and each person you add gets a
  seat.
- **Adding people here is optional and new.** The group is made first, then the people, one by one. If some couldn't be added, the group
  opens on People with "Couldn't add Sam. Try again here." The group isn't lost, and pressing Create twice doesn't make two.

### 9. Who pays?

- The left has the table, with each person's chance at their seat, on a phone too. The right has **Same chance** or **By what's owed**, and
  who's in. Clicking a seat also leaves someone out.
- **Deal the slips.** Nothing moves until the server has answered. Then the cat deals everyone a face-down slip with a paw on it, and
  they turn over one at a time, "Not Sam", until the last one says "Pays". About 3 seconds, however many people there are.
- **A click or a key skips to the end.** Then "Sipho pays." (or "You pay."), **Add the bill, paid by Sipho** and **Go again**, which fetches
  the chances again and waits for you.
- The server picks the winner, as today, and the slips only show it. Today's messages stay: changed chances, someone no longer in the
  group, no connection.
- Reduce motion goes straight to the result. A screen reader hears the result once.

### 10. Running a bill

Follows 4b §2, with the same stages, sums, tip rules, locking, and "Keep mine". What differs on a website:
- **The empty slip:** drop a photo on it or choose one, **Type it in**, or **Split it evenly**, which opens Add an expense. On a phone the
  button opens the camera. Today's privacy note stays, word for word.
- **The name is made from the day and time,** and you're paying, in the group's currency. All three can be changed until the first photo
  or item is sent. That's when the bill is created.
- **The code lies in the middle of the table** once there are items, always dark on white, with "Scan this and tap what you had". Friends take
  a seat as they join, with their share so far. On a phone there's no table, and **Show the code** opens it.
- **No "fix" mode.** Clicking a line takes it, with your paw print. A pen on each line fixes it.
- **One orange button:** "Split R 819,50". It opens the split, which locks the bill: everyone's amount, "Who is Zane in the group?" for a
  guest, and what happens to items nobody took. **Confirm** saves it; going back unlocks it.
- **Done:** the cat deals the shares and then eats from its bowl.
- **An empty bill is cancelled when you leave by a link on the page.** Closing the browser tab can't do that reliably, so then it stays under
  bills being split, where it can be cancelled.
- A tip percentage is remembered until the tab closes. "Keep mine" is remembered in that browser.
- **Setting a tip no longer wipes the other charges.** The website has the same bug the app had.

### 11. A friend's side of a bill

- **Joining:** the bill's name, who's paying, one box for your name, **Join as a guest**, and "In this group already? Sign in". Their seat fills
  in as they type. Nothing else is asked.
- **Tapping what you had:** the slip, with "What did you have?", a paw print on what they take, and who else took each thing. Their share
  so far is in the middle of the table, or in a bar at the bottom of a phone, with how much hasn't been taken yet.
- **While the host checks the split:** "The host is checking the split. Hang on.", tapping is off, and the bar says "Your share if this is
  confirmed".
- **Confirmed:** "Your share is R 403,15", who to pay, and the cat at its bowl, on a phone too. A guest can't read the bill any more by
  then, so this uses the last figures the server sent while it was locked. If there are none, today's words.
- Cancelled, closed, or a link that doesn't work: today's words.

### 12. The other pages

- **Front page:** "Split costs, not friendships.", "Unlimited expenses, no ads, free forever. Track who owes what in your flat, your friend
  group or your next trip." and **Sign in or create an account**. On the right, **a table anyone can try:** an amount, − and + for 2 to 10
  people, and **Split it**, which has the cat deal the shares. It uses Kitty's real splitting, so the cents add up. Nothing is sent or saved.
- **Invite:** the envelope opens and the letter slides up out of it, once: "You're invited to", the group's name, and the spot you'd take
  over. **Join group.** The letter starts fully inside the envelope and never shows below it. A used or expired link is a closed envelope
  with today's message.
- **Notifications:** the cat with its collar and bell over one table of Phone and Email switches. Each saves as it's switched and goes back
  if that fails. The bell rings once after something is switched on. Email stays off until your address is verified, with today's words.
- **Wrapped** keeps its look. The new header mustn't change it.
- **Not found and something went wrong** get the new frame, with a way back.

### 13. The shared code

Some of the app's plain logic is needed here too: the group's colour, the answer at the top of a group, the days, the bill's stages, tips
and made-up names. It moves to `packages/core`, with its tests, and the app uses it from there. The app's behaviour doesn't change.

## Left to the builder

- File and component split, and how the group's pages share the layout.
- How the page learns that something was just saved, so the cat knows to play it.
- Where the shared art lives, and how it's drawn on a web page.
- Exact easings, sizes and timings within the totals above.
- The order of work, except: the server's colour first, since New group and the drop-down need it.

## Calls Claude made (the owner didn't decide these)

- **The table on the front page** that anyone can try.
- **Adding people while making a group.** The owner saw both of these in the mockup and raised nothing.
- **Who pays? has the cat dealing slips,** where the app has the fish in the bag. The owner was told they differ.
- **Asking for news every 20 seconds,** so someone else's payment can show up to 20 seconds late.
- **Several things at once** are one message, not a queue of animations.
- **Anyone in the group can change its colour,** and it shows in Activity.
- **On a phone, the colour is under People.** There's no drop-down there.
- **The phone app's code learns the saved colour** now, without a release.
- **"I've paid Sipho" goes to Settle up** when there's a choice to make, and otherwise records it straight away, without asking. It can be
  deleted under Paid.
- **An empty bill can be left behind** if the browser tab is closed.
- **The invite page and guests always see sky,** whatever the group's colour.
- **One PR** for all of it.

## Done when

- Tests pass for: the colour saved, refused, absent, and changed without the name, and an old app's request still working; the colour
  falling back to the id; who gets a seat and in what order, at each table size; every row of §3's menu; the cat's moments playing
  once, only after a save, and not with reduced motion; news of one thing, several things, your own, and while a form is open; levelling
  shares to the cent; making a group when a person can't be added; the draw showing the server's winner; every stage of a bill; charges
  surviving a tip; the guest's last figures. All existing web, mobile, core and ledger tests pass, and typecheck.
- **The browser tests pass** with the new words, and cover the table's menu, a changed colour, and a guest joining and finishing.
- Every page is looked at in light and dark, at phone, laptop and 2560 px widths, next to the mockup, with nothing overlapping or running
  off the side.
- Everything in §3 to §11 can be done with the keyboard alone.
- Links to a group, an invite, a bill, an AI draft and a notification still open.
- Wrapped looks as it does today.
- The owner has tried it, and is asked before anything is pushed, opened as a pull request or merged. Merging puts it live and adds the
  colour column to the real database.
