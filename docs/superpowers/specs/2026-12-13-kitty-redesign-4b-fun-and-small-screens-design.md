# Kitty redesign, piece 4b: the fun and small screens in the app (design)

Agreed with the owner on 2026-12-13 over clickable mockups, kept in `docs/design/fun-screens/` (open them in a browser). Each
screen follows one of them:

| Screen | Mockup |
|---|---|
| Who pays? | `2-the-name-comes-out.html`, the third phone, with **Swap box and bag** pressed |
| A friend at the table | `4-the-bill-at-the-table.html`, the first phone |
| Running a bill | `5-one-slip-that-leads.html`, the first phone |
| The eight small screens | `6-the-small-screens.html` |

The other files there are versions that weren't chosen. This document wins over all of them.

Piece 4 takes the new look to everything that doesn't have it yet: (a) the group screens, done; **(b) the fun and small screens in
the app, this one**; (c) the website. Onboarding comes after all of it.

- **Why:** these screens still look like the old app, and two of them are the ones people use together, out with friends.
- **What the owner asked for, in their words:**
  - "I like the idea of everyones name being thrown into a bag", and the cat coming out with the name "like a fish in its mouth".
  - On splitting a bill: "since people would usually just say I will pay you back, this has to be something that is also quick and
    easy like that else people would jjust opt to not use it". And: "we still need to make it look like it is easier and faster."
  - On Wrapped: "I think we skip the wrapped for now".
  - From before: "it runs into the problem of we using the same thing everywhere."
- **Vibe rule, unchanged:** playful in the frame, plain and exact in the figures.

## Goals

- **Splitting a bill starts with the camera, not a form,** and one orange button always shows what to do next.
- **Nobody has to type** to split a bill that scans well.
- **Who pays? is worth watching:** names go into a bag and the cat comes up with one.
- **The small screens** get the new look and ask for less typing, with nothing they do today lost.
- **The cat has a different joke each time,** and stays away from screens that are only for getting something done.

## Non-goals

- **Wrapped.** It keeps its current look. People only see it a month or more in, so it can wait. Its mockup is kept.
- **Part (c).** Guests who scan the code use the website, so they keep the old look until then.
- Any server or API change. Any new library. Haptics or sound. A new APK release.
- Faster or better receipt reading. This design shows the result well; it doesn't change how it's read.

## Anti-goals: it fails, even if it works, if

- splitting a bill takes more taps than today, or a person has to go looking for the next step;
- a wrong or in-between figure is ever shown, or the cat ever covers a figure;
- the amounts someone confirms aren't the amounts that get saved;
- the cat comes up with a name the server didn't pick, or the animation suggests the draw can be influenced;
- anything loops near money, or anything moves when the phone's "remove animations" setting is on;
- an animation makes people wait: a tap skips it;
- in dark mode a darkened orange or brown background appears.

## Constraints

- Expo 58, React Native 0.88, expo-router, `react-native-svg`, React Native's own `Animated`. `expo-clipboard` and
  `expo-image-picker` are already installed. Nothing new to install.
- Light and dark mode through `theme.ts`; Plus Jakarta Sans; money in tabular figures. Text reaches 4.5:1.
- Table bills, as the server has them today:
  - a bill needs a name (1 to 80 letters), a currency and a payer when it's created, and **none of them can change afterwards**;
  - only the host can change items, tip, locking and confirming, and items and charges only while it's open;
  - a scan fills an **empty** bill by itself, including tip and service charge. If the bill has anything on it, the scan waits as a
    suggestion the host has to accept.
- Who pays?: the server picks the winner and records it before anything is shown.
- Red-green tests in `apps/mobile/test`. Existing tests whose words or layout change are updated, not deleted.

## Approaches

**Who pays?** Seen as mockups: a paw that spins and stops on someone; names dropped in a box; the cat picking a cushion. The owner
chose the names going into a bag, then picked how the cat brings one out: hugging a coin like the app icon, holding a slip of
paper, or **holding a fish (chosen)**.

**Running a bill.**
1. *Step by step:* three screens with one button each. Easiest to follow, but it looks like work before anyone has started.
2. *One live slip:* everything on one slip. Looks quick, but the split and "Who is Thabo?" sit far down, where they're easy to miss.
3. **Chosen: the mix.** The live slip, with one orange button that changes as you go.

**Making sure the amounts shown are the amounts saved** (Claude's call). Friends can still tap while the host is reading the split.
1. **Chosen: opening the split locks the bill, and closing it unlocks it.** The server already does both. It replaces the separate
   "Lock the bill" button, so nobody has to know what locking is.
2. *Leave it open and refresh the figures:* the amounts could change under the host's thumb as they tap Confirm.

**New art** (Claude's call): drawn in the Blender scripts and exported, like every other pose, so one source makes all the art.
Plain objects that aren't the cat (the envelope, the slip's torn edge, the bag's shadow) may be drawn in the app.

## Design

Who pays? and both table screens use the group's colour across the top, as the other group screens do. The small screens use the
sky band (`#e0f2fe`, dark `#0c2d44`). Every screen has a back arrow and its title on the band.

### 1. Who pays?

```
  ← Who pays?
   <°  You  25% ><     <°  Sam  25% ><
   <° Lerato 25% ><    <° Sipho 25% ><
              /\___/\
             |~~~~~~~|
             |  bag  |
  [ Same chance  |  By what's owed ]
       Tap someone to leave them out.
  [            Draw a name             ]
```

- **Everyone is a fish** with their name and their chance on it, as the server's preview gives it. You are orange; the others take
  blue, violet, green, pink and teal in the group's order, then start again. The fish keep their light colours and dark text in
  dark mode. A long name is shortened on one line.
- **Tapping a fish** leaves that person out: it goes grey and loses its percentage. Tapping again puts them back. Under two people,
  the button is off and it says "Pick at least two people."
- **Same chance / By what's owed** are today's Equal and Weighted. By what's owed adds today's line: "Whoever owes the most is
  likelier to pay."
- While the chances load there's no percentage, and the button is off, as today.
- **More people:** up to six are two to a row. From seven, they're smaller and three to a row. From thirteen, the fish scroll
  above the bag.

**Drawing.** The button shows it's busy until the server has answered. Nothing is thrown before that. Then, in about 3 seconds:
1. The fish are tossed into the bag one after another. However many there are, this takes no more than 1.3 seconds.
2. The bag shakes. The cat's ears show on one side, then the other.
3. The cat comes up with the winner's fish in its mouth, tail flapping twice, then still.
4. Under it: "Sipho pays." (or "You pay."), "Everyone in the group can see this.", then **Add the bill, paid by Sipho** and
   **Go again**.

- **A tap anywhere skips to the end.** Nothing else can be pressed while it plays, as today.
- **Go again** puts the fish back and fetches the chances again. It doesn't draw until "Draw a name" is pressed.
- The full name is always in the words below, even when the fish shortens it.
- **"Remove animations" on:** straight to step 4, with everything still.
- **Screen readers:** a fish reads "Sam, 25 percent, in the draw" and works as a checkbox. The animation is hidden from them, and
  "Sipho pays." is announced once, at the end.
- Today's messages stay as they are: changed chances, someone no longer in the group, no connection.

### 2. Running a bill

**The first screen is the empty slip.** "At the table" in the group opens it straight away.

```
  ← Sunday lunch ✎          ( You're paying v )
     (o)            (+)            (#)
   Scan slip      Add item      Show code
 ┌────────────────────────────────────────┐
 │  ▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬                     │
 │  Take a photo of the slip and Kitty    │
 │  fills this in.                        │
 │  Type it in · Choose a photo           │
 │  Everyone had about the same?          │
 │  Split it evenly                       │
 └─/\/\/\/\/\/\/\/\/\/\/\/\/\/\/\/\/\/\/\─┘
  [            Scan the slip             ]
```

- **Nothing to fill in first.** The name is made from the phone's day and time: before 11:00 "Sunday breakfast", before 16:00
  "Sunday lunch", otherwise "Sunday dinner". Between midnight and 04:00 it's the day before's dinner. You're the payer, in the
  group's currency.
- **Tapping the name** edits it in place. **Tapping "You're paying"** opens a panel with who's paying and the currency. If someone
  else pays it reads "Sam is paying", and a currency that isn't the group's shows after it.
- **The bill is created when the first photo or item is sent,** not before, so leaving an empty slip leaves nothing behind in the
  group. From then on the name, payer and currency are fixed, so the pen and the arrow go away.
- **Split it evenly** opens the normal Add an expense with the name and payer filled in. Nothing is created here.
- **What happens to the photo** (today's privacy note, word for word) is on the empty slip, small, under the links.
- **A bill that never got any items doesn't stay behind.** A photo needs a bill to belong to, so a photo that can't be read leaves an empty
  one. Leaving the slip then cancels it without asking, and so does choosing Split it evenly. If a photo is still being read, the bill stays, so
  the host can come back to it. If cancelling fails, the bill stays in the group's list, where it can be cancelled later; with nothing on it, it can't be confirmed.
- **Offline,** "At the table" stays off in the group, as today. If the connection drops while the slip is open, everything on it is off with
  "Needs a connection", except Split it evenly on an empty slip, which works offline as adding an expense does.

**The orange button, and the line above it.** The matching round button is orange too; the others are plain.

| Where things are | Line | Button |
|---|---|---|
| Empty slip | | Scan the slip |
| Reading | Reading the slip… | Scan the slip (off) |
| Reading for over 20 seconds | Still reading. You can type the items meanwhile. | Type it in |
| Items are in, and nobody has joined or tapped | Does it match the paper slip? Tap a line to fix it. | Looks right, show the code |
| The code has been shown, or someone has joined or tapped | "5 of 6 items taken", or "Everything has been taken" | Split R 775,50 |
| …and nobody has tapped anything | Nobody has tapped anything yet. | Split R 775,50 (off) |

**The first three rows are only for a slip with no items.** Once there are items, the button follows the items, whatever the latest photo is
doing: a photo being read shows "Reading the new photo…" as a line on the slip, and a photo that failed shows its message only until
there are items.

Opening a bill again works out the stage from the bill itself, by the same table. "The code has been shown" is only remembered while
the screen is open.

**Scanning.**
- "Scan the slip" opens the phone's camera. "Choose a photo" opens its gallery.
- The slip shows grey lines while it reads. When it's done, the items appear one after another from the top, in under a second.
- **If it can't be read,** today's message shows on the slip, and the button becomes **Type it in**, with "Scan again" beside it.
- **Scanning again** when there are items asks on the slip, as today, "Kitty read 6 items (R 705,00). Use them instead?", with **Use
  them** and a new **Keep mine**. Replacing items removes what people tapped, so if anyone has, it adds "Everyone will have to tap again."
  The question never blocks the orange button. The server can't be told "Keep mine", so this phone remembers it for that photo
  and doesn't ask again, even after the app is closed.
- **Use them also replaces the tip and charges on the server.** If the new slip has a tip printed on it, that one is used. If it doesn't, the
  host's tip is put back: a percentage is worked out on the new items, an amount stays the same.

**Fixing and adding items.**
- Before the code is shown, tapping a line opens it in a panel: name, how many, price, **Save** and **Remove**.
- **Add item** and **Type it in** open the same panel, empty. After saving, "Add another" is right there, so typing a whole slip
  doesn't mean going back each time.
- Each save sends the whole list, as today. If it fails, the panel stays open with what was typed and the error.
- After the code has been shown, tapping a line takes it instead (below). **Fix an item**, a quiet link under the slip, makes lines
  open the panel until "Done". Fixing an item keeps who took it.

**Tip.** A row at the bottom of the slip: None, 10%, 12%, 15%, Other. One tap sets it. Other opens a small panel for any percentage or an
amount.
- A percentage is of the items only, rounded down, as today. **If the items change, a percentage the host tapped or typed is worked out
  again.** An amount never moves, whether the host typed it or it was printed on the slip.
- The server only stores the amount. The app remembers the percentage for that bill until the app is closed. After that the tip shows as
  Other, with the amount, and stays put until the host picks again. The app never guesses that R 70,50 was meant as 10%.
- **Items and tip are two saves.** While the second is on its way, or if it failed, "Split" is off. If it failed, the slip says "The tip didn't
  update." with **Try again**. Friends may see the old tip for that moment, in a figure marked "so far". The split itself never shows one.
- **Service, delivery and other charges from the scan are kept** and shown as their own lines. Today, setting a tip wipes them
  without saying so. That's a bug, and this fixes it.
- The total under it is items plus every charge.

**The code.** A panel with the QR code (always dark on white), "Scan this and tap what you had", "No account needed.", **Share the link
instead** and Copy. Below, the people who are in, as faces: "Thabo, Sam and Lerato are in", or "Waiting for your friends…". It updates
by itself. **Back to the slip** closes it.

**Tapping what you had.** Each line then has a round space at the left. Tapping the line drops your paw print there and tints the
line; tapping again takes it off. Everyone who took it shows as initials, with "shared by 2" or "just you".
- The paw lands when you tap. If saving fails, it comes off and the error shows.

**The split.** "Split R 775,50" locks the bill, then raises a panel: "Here is the split", and everyone with their amount, as the server
worked it out.
- **Someone who joined without an account** has "Who is Thabo in the group?" right under their name, with the members and "Add
  Thabo". Confirm stays off until everyone who took something is matched.
- **If something wasn't taken:** "What nobody took is shared between everyone who tapped something."
- **Confirm** saves it. Closing the panel unlocks the bill so people can carry on tapping.
- If locking fails, the panel doesn't open and the error shows. If unlocking fails, the panel stays with the error.
- **A bill that's already locked** when it's opened (say, the app was closed here) opens on this panel.

**Done.** The cat eating from a bowl, "Split!", and "Everyone can see what they owe you. Nobody has to remember it." (or "…what they owe
Sam."). **Back to the group.** No coin drops there, as agreed in part (a). With "remove animations" on, it's simply shown.

**Cancel this bill** is a quiet link at the bottom of the slip, and now asks first: "Cancel this bill? Nothing will be recorded."

### 3. A friend at the table

- The band: "Splitting the bill", the bill's name, and "Sam is paying. Tap everything you had."
- The same slip and the same paw print. No tip buttons, no editing.
- **At the bottom, while the bill is open:** "Your share so far" and the amount, and under it "R 68,20 hasn't been taken yet" or "Everything has been
  taken". The sums are today's.
- **While the host looks at the split:** "The host is checking the split. Hang on.", and tapping is off. The bar changes to "Your share if this
  is confirmed" with the server's amount, as today, and if something wasn't taken, "Includes your part of what nobody took." It all goes back
  to "so far" if the host closes the panel. It says "The host" because the bill doesn't tell the app who that is.
- **When it's confirmed:** the cat and its bowl, "Your share is R 319,74", and "Pay Sam. It's already in the group, so nobody has to
  remember it." with **See it in the group**. If you paid, owe nothing, or the final amount isn't known, today's words.
- **Cancelled or closed:** today's words on the slip.
- Before there are any items: "No items yet. The host is adding them."

### 4. The small screens

**Signed out.** The cat from the app icon, hugging its coin, with its tail curled up. "Split costs, not friendships.", "Unlimited
expenses, no ads, free forever.", **Sign in**, and "New here? You can create an account on the next screen." Notices and errors
show above the button, as today.

**Opening an invite.** An envelope with a red paw print seal. The letter slides out once: "You're invited to" and the group's name, which
wraps to two lines and then shortens. Under it, today's line about the spot you'd take over, when there is one. **Join group** stays at
the bottom. A link that's expired or used shows the closed envelope and today's message.

**Joining with a link.** The closed envelope, "Got an invite link?", "Copy it, then come back here."
- **Paste the link** reads what was copied, only when it's tapped, and opens the invite.
- If that isn't a Kitty link: "That doesn't look like a Kitty invite link.", and the box to type it opens, empty.
- **Type it in instead** opens the same box.

**Me.** Your initial, name and email on the band. Then one list: **Notifications** ("Phone and email", "Phone only", "Email only",
"Some on", or "Off"), **Owing limit** (the amount, or "Off") and **Your pay** ("On the 25th", or "Not set"). **Sign out** has its own
card and works even if nothing else loaded, as today.
- *Phone only* means every phone switch is on and every email switch is off, and the same for the others. Any other mix is "Some on".
- A value that hasn't loaded is left blank. It never shows "Off" or "Not set" by guessing.

**Notifications.** The cat wears a collar with a bell, over one table: a row for each kind of news, with a switch for **Phone** and one
for **Email**.
- Each switch saves as it's flipped and goes back if that fails, as today.
- **The bell rings once when something has been switched on** and saved. Not when switching off, and not with "remove animations" on.
- "Weekly: what you owe (Mondays)" becomes "What you owe, every Monday". The website shares these words, so it changes there too.
- "Verify your email address to get email." stays, with the email switches off.

**Owing limit.** A large coin like the one on Home, with its ring, showing "You owe", the amount, and "41% of your limit". Under it, the
limit with − and +.
- **The figures are Home's own:** the same "You owe", including bills, and the same ring. "Count bills too" changes what the ring counts,
  as today. Over the limit, the ring is full and red and the line says how much over.
- **− and +** move by a step that suits the amount: R 100 for limits of R 1 000 or more, R 10 from R 100, and R 1 below that, in
  whatever the main currency is. − stops at one step. **Tapping the amount** types it.
- **No limit yet:** the amount is empty with the keyboard open, the ring is empty, and − and + appear once there's an amount.
- **Save** and **Turn off** work as today. Nothing is saved until Save, except "Count bills too", which saves as it's flipped, as today.
- Percentages are rounded down, so it never says 100% before it's reached.

**Your pay.** What you're paid each month, large. Then a grid of 1 to 31 to tap your payday, instead of typing it, and a line: "Paid on the
25th of every month." or, for 29 to 31, "Paid on the 31st, or the last day in shorter months." Save and Remove pay as today, including
needing a connection.

**A link from your AI assistant.** "Check and save" with "Your AI assistant filled this in. Nothing is saved until you tap Save." on the band.
Under it, the card Tell Kitty already shows, with everything it does today.

### 5. Small fixes on Personal

Left over from piece 2, all small:
- Editing a bill or your pay opens the amount written like everywhere else: "100,00", not "100.00".
- A bill ticked as paid has an actual tick in its green circle.
- Pay set in a currency that isn't your main one says "Not counted", like bills do, instead of looking as if it counts.

### 6. The art

Drawn in `docs/design/mascot/` from the cat's own parts and colours, and exported with the others:
1. **The cat coming up with a fish in its mouth,** with the fish's body and tail as separate layers, so the app can colour it, write the
   name on it and flap the tail. The head is its own layer, so the ears can show first.
2. **The paper bag,** back and front, so the cat sits inside it.
3. **The icon cat** with its coin, from the pose that already makes the app icon.
4. **The cat with the collar and bell,** the bell on its own layer.
5. **The cat at its bowl.**

The owner sees renders of all five, next to the mockups, before they're used in a screen.

## Order of work

1. **Time the scan first,** on two or three of the owner's real slips, including a long one and a crumpled one: how long it takes, and how many
   lines come out right. This design assumes it's usually quick and right. **If it usually takes over 10 seconds, or most slips need
   fixing, stop and talk to the owner** before building §2.
2. The art, for the owner to approve.
3. The rest, in whatever order suits the builder.

## Left to the builder

- File and component split, and how the slip is shared by the host's and the friend's screens.
- Exact easings, timings within the totals above, and sizes on small phones.
- How the name and payer get to Add an expense.
- The drawn icons, in the style of the ones there now.

## Calls Claude made (the owner didn't decide these)

- **Opening the split locks the bill,** and the Lock and Unlock buttons go.
- **The bill is only created with the first photo or item.** After that its name, payer and currency can't change, because the server doesn't
  allow it. Today that's already so once you press Start.
- **Tapping a line fixes it before the code is shown, and takes it afterwards.** The mockup only showed taking it.
- **"Choose a photo" and the privacy note** are on the empty slip. The mockup left them out.
- **Cancelling a bill asks first.** Today it doesn't. A bill with nothing on it is cancelled without asking when you leave it.
- **A tip percentage follows the items, an amount doesn't,** and what happens to the tip after a second scan.
- **"Keep mine"** is new, and is remembered on the phone.
- **Friends see "The host is checking the split",** with what they'd owe if it's confirmed.
- **A service charge from the scan survives setting a tip.**
- **The fish colours,** the sizes for bigger groups, and tapping to skip the draw.
- **Go again** doesn't draw straight away.
- **"What you owe, every Monday"** also changes on the website.
- **How far − and + move** the owing limit.
- **One PR** for all of it.

## Done when

- Tests pass for: the draw starting only after the server's answer, showing the server's winner, skipping on tap, and going straight to
  the result with animations removed; the stage and button for every row of §2's table, including reopening a bill; a bill not being
  created until there's something on it; the made-up name at each time of day; a failed scan, a slow scan and a second scan; fixing an
  item keeping who took it; a tip percentage following the items, an amount staying put, a second scan with and
  without its own tip, a failed tip save keeping Split off, and charges surviving it all; Keep mine being remembered; a failed old photo not
  affecting a slip with items; an empty bill being cancelled on leaving, but not while a photo is read; the friend's bar open and locked; locking on open, unlocking on close, and both
  failing; Confirm staying off for an unmatched guest; pasting a good link, a wrong one and nothing; every Me summary, loaded and not;
  the bell only after a saved switch-on; the limit's steps, percentages and first use; the payday line; the three Personal fixes. All
  existing mobile, web and core tests pass.
- On the Android emulator, in light and dark mode: every screen here compared with its mockup; a whole bill split with a guest joining from
  a browser; the draw watched with 2, 6 and 13 people, with animations on and removed; large text in the phone's settings doesn't cut
  off a figure; links to a bill, an invite and a draft still open.
- **A bill that scans well takes 9 taps or fewer and no typing,** counted on the emulator from opening the slip, with one thing taken by the
  host, one guest to match and a 10% tip. The camera's own "OK" isn't counted.
- The owner has tried it on the emulator.
