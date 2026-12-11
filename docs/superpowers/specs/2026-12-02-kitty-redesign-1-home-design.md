# Kitty redesign, piece 1: new look, tab bar and home screen (design)

Agreed with the owner on 2026-12-01/02.
- **Why:** on first sign-in the owner saw an almost empty "Your groups" screen and "doubted the quality of the app". The
  whole app feels cheap, "like one of those apps you download once and delete". It should feel **polished and
  trustworthy, but warm and playful**, use patterns people already know, and stay focused (no padding with features).
- **Vibe rule:** playful in the frame (words, empty states, the cat mascot), plain and exact in the figures. No jokes or
  looping animation next to money.
- **Look:** the owner chose the calm page (stone-50, white cards, orange as an accent) with a cat theme.
- **Mascot:** an orange cat drawn in Blender, locked in by the owner after several rounds (`docs/design/mascot/`).
- **Font:** the owner chose Plus Jakarta Sans and approved adding `expo-font`.
- **Currencies on the coin:** the owner chose "main currency plus extras" over converting to one total.

The redesign is four pieces, in this order: **1, this one**; 2, a Personal tab (bills, monthly pay, "what's left of your
pay"); 3, a Kitty-styled sign-in page (Keycloak theme); 4, the new look on every other screen and on web. Onboarding
comes after all four.

## Goals

- **Android app only** (`apps/mobile`). Web is untouched until piece 4.
- **A tab bar with three tabs: Home, Groups, Me.** The Personal tab arrives with piece 2. No "coming soon" tab.
- **A Home screen** built around a coin showing what you owe and what you're owed across all your groups, which flips
  between the two with a cat animation. Under it: a labelled AI box and your top groups.
- **A finished-looking first sign-in** (no groups): the sleeping cat on an "All square" coin, and clear ways to start
  or join a group.
- **The visual foundation:** Plus Jakarta Sans everywhere, the calm page, the cat mascot, and an app icon (Kitty
  currently ships Expo's default icon).
- **Settings people can find:** the Me tab holds the account, notification settings, the new owing limit, and sign out.

## Non-goals

- The Personal tab, bills, monthly pay and "what's left" (piece 2).
- The sign-in page itself (piece 3). The app's own sign-in screen keeps its current layout, in the new font.
- Restyling the group screens, expense forms, settle, roulette, Wrapped or web (piece 4). They get the new font only.
- Onboarding. Converting between currencies. Any server or API change.
- Cat poses beyond the three below (for example, the "happy" pose for a settled group). Rive or Lottie. Haptics.
- A custom splash screen (Expo's default shows the new icon).

## Anti-goals: it fails, even if it works, if

- the main number is ever hidden behind a tap (the coin opens on a number, straight away);
- anything moves in a loop next to a balance, or motion ignores the phone's "remove animations" setting;
- there's a "coming soon" placeholder anywhere;
- the cat in the app differs from the locked art;
- the coin shows a converted or estimated figure.

## Constraints

- Expo 58, React Native 0.88, expo-router, `react-native-svg` (installed). **One new dependency: `expo-font`**, with its
  config plugin embedding the fonts at build time, so nothing loads at runtime. Anything else new needs the owner's OK.
- Data comes only from `GET /groups` (`GroupSummaryDto.myNet`: per group, my net per currency, non-zero only) and
  `GET /me`, through the existing cached loaders, so Home works offline like the groups list does today.
- Light and dark mode, through `theme.ts`.
- Icon and embedded fonts are native changes: they need a dev-client rebuild.
- Tests: Jest in `apps/mobile/test`, red-green, as the repo already does.

## Approaches

**The mascot's art.** Four were tried or weighed:
1. Shapes typed directly into code (SVG): tried twice; the owner judged it not up to standard.
2. AI image generation (Nano Banana) and then tracing: the owner tried it; outputs kept drifting off-style (too chubby).
3. Rive, Lottie or three.js: rejected. Rive and Lottie need a designer working in their editors plus a new library;
   three.js would make the cat 3D, which clashes with the flat look, and adds weight.
4. **Chosen: drawn in Blender as 2D Bézier curves from scripts, exported as vector paths, drawn in the app with
   `react-native-svg` and animated with React Native's own `Animated`.** No new library, and the app shows exactly the
   approved art.

**Currencies on the coin.** "Main currency plus extras" (chosen) is always exact and needs no server work.
"Convert to one total" was rejected: the figure is an estimate that moves with rates, and it needs a new endpoint.

**Navigation.** expo-router's built-in `Tabs` with Kitty's own styling (chosen), over a hand-built tab bar.

## Design

### 1. Look

- **Page:** stone-50 background, white cards, the existing palette in `theme.ts` (light and dark). Orange `#ea580c`
  stays the accent for buttons, links and the selected tab.
- **Font:** Plus Jakarta Sans Regular (400), SemiBold (600) and Bold (700), set as the default for all text in the app.
  On Android a custom font ignores `fontWeight`, so the theme maps each weight to its own font family, and existing
  `fontWeight` styles must still come out in the right weight.
- **Money figures** use tabular numbers so amounts line up.
- **Cat colours:** body `#f97316`, outline `#c2410c`, inner ear `#fdba74`, eyes `#1c1917` with a white glint, nose
  `#e8798a`, mouth and toe marks `#7c2d12` / `#c2410c`.

### 2. Navigation

- The signed-in area gets a tab layout: **Home**, **Groups** (today's list) and **Me** (today's Account screen,
  extended). Each tab has a small icon drawn with `react-native-svg` (no icon library).
- Everything else stays a stack screen pushed over the tabs with the tab bar hidden: a group and its screens, new
  group, invite, notifications, the AI draft link (`/d/…`) and table links (`/t/…`). Deep links and push-notification
  links must keep working.
- After sign-in, people land on **Home** (today it's the groups list).

### 3. The coin (Home)

**Totals.** From `/groups`: for each currency, *owe* is the sum of my negative nets and *owed* the sum of my positive
nets, across groups.

**Main currency.** The base currency most of my groups use; on a tie, the first of those groups in the list. With no
groups, ZAR. (Amounts in different currencies can't be compared without converting them, which this piece doesn't do.)

**Faces.**
- **"You owe" face:**
  - The owe total in the main currency.
  - Beneath it, one quiet line: other currencies first ("and €20", or "and €20, $15"), then the limit ("of your R1,000
    limit").
  - With no limit set, the line offers "Set a limit", which opens the limit setting on the Me tab.
- **"You're owed" face:**
  - The owed total in the main currency, with the extras line for other currencies.
  - "across N groups", where N is the number of groups that owe me.
- **Which face opens:**
  - "You owe" by default.
  - If I owe nothing but am owed something, "You're owed".
- **All square** (groups exist, nothing either way):
  - "All square, R0" with the sleeping cat.
  - No flip, because there's nothing on the other side.

**Ring** (round the coin's edge):
- **Owe face:** a red ring fills to owe ÷ limit, capped at full. Over the limit, the ring is full and the line reads
  "R120 over your limit" in red.
- **No limit set:** the edge is a plain light rim.
- **Owed face:** a full green ring when something is owed, otherwise the plain rim.

**The flip** (about 1.2 s; taps during a flip are ignored). This is the animation the owner approved in the browser
mockup:
1. The paws let go and fade.
2. The head ducks down behind the coin's top edge, clipped so it disappears behind the coin.
3. The coin turns edge-on, swaps faces, and turns back.
4. The cat hops back up with a small overshoot, and the paws return.

**Reduce motion.** When the phone's "remove animations" setting is on, the cat doesn't move and the faces swap with a
quick cross-fade.

**Accessibility.** The coin is a button, for example: "You owe R367, and €20. Double-tap to see what you're owed."

**Dark mode.** The coin face uses the card colour, and the cat is unchanged.

### 4. Home, top to bottom

1. **Greeting:** "Good morning / afternoon / evening, {first name}" from `/me`. No header title.
2. **Offline note and the waiting-to-sync list**, as on today's groups screen.
3. **The coin** (§3).
4. **The AI box, labelled:**
   - A card titled "Tell Kitty", with one line of explanation: "Add an expense or ask a question in plain words, like
     'petrol R600 with Sam' or 'how much do I owe?'"
   - Below that, today's `PlainEntry` input.
   - Its behaviour, offline handling and AI notice don't change.
   - It only shows when I'm in at least one group, as today.
5. **Your groups:**
   - Up to three groups, the ones with the biggest balances first.
   - Rows look like today's group rows, restyled.
   - "See all" goes to the Groups tab.
6. **Pull to refresh**, as today: sync, then reload.

### 5. First sign-in (no groups)

1. **The coin:** "All square, R0" with the sleeping cat.
2. **Text under the coin:**
   - Headline: "Start your first group".
   - Body: "For your flat, a trip or a dinner. Kitty keeps track of who owes what."
3. **Primary button "Start a group":** goes to new group. When offline, it shows "Needs a connection", as today.
4. **Secondary button "Join with an invite link":**
   - Opens a small screen with one field where people paste an invite link.
   - It accepts the site's `https://…/invite/<token>` and `kitty://invite/<token>`, then opens the existing invite
     screen.
   - Anything else shows: "That doesn't look like a Kitty invite link."
5. **One line about the AI:** "Once you're in a group, you can tell Kitty about expenses in plain words."

### 6. Groups tab

Today's list, restyled rows. "New group" sits in the header. The AI box moves to Home and no longer appears here.

### 7. Me tab

1. Today's account card: avatar, name, email.
2. "Notification settings", as today.
3. **New: "Owing limit"**
   - **The row:** shows the limit (for example, "R1,000") or "Off".
   - **Its screen:** an amount field in the main currency, with "Save" and "Turn off".
   - **Storage:** on the phone, keyed by the signed-in user (`userKey`), so a different account on the same phone
     doesn't inherit it.
   - **Currency:** if the main currency later changes, a saved limit in another currency is ignored and shown as "Off".
4. Sign out, as today.

### 8. Mascot in the app

- **Source of truth:** `docs/design/mascot/kitty_lib.py` and `kitty_poses.py` (run with
  `blender --background --python kitty_poses.py`), plus the approved renders `cat_*.png`.
- **Export:**
  - An export script turns each pose's Blender curves into SVG path data, keeping their stacking order.
  - Filled shapes become filled paths. Lines and outlines become stroked paths with round caps, at the widths in the
    scripts.
  - The app draws them with `react-native-svg`.
  - Output must match the renders.
- **Poses in piece 1:**
  - **Peeking**, on the balance coin. The head and the paws are separate layers, because the flip moves them
    independently.
  - **Asleep**, for "All square" and first sign-in. It lies still: "All square, R0" is a balance, and nothing loops
    next to a balance.
  - **The icon** (§9).
- **The coin in the app is drawn by the app**, not by the art: a card-coloured circle with the ring. The cat is drawn
  to sit on it.

### 9. App icon

- **Android adaptive icon:**
  - Foreground: the approved hugging-the-coin cat, inside the safe zone.
  - Background: peach `#ffedd5`, as in the approved render.
  - A one-colour version for Android's themed icons.
- **iOS icon:** the same art, flattened.
- **Size check:** before it ships, check it reads at home-screen size (about 48 px).

## Left to the builder

- Route and file structure, component split, and how the default font is applied.
- Exact easing and timings within the flip's roughly 1.2 s.
- How the export script is written, and whether the generated SVG becomes components by script or by hand.
- The test list, within: coin totals and main-currency choice, extras line, ring and limit states, all-square and empty
  states, invite-link parsing, the limit stored per user, tabs present, the reduce-motion path.
- The calls below can be revisited if building shows a better option. Say so in the PR.

## Calls Claude made (the owner didn't decide these)

- **Owing limit storage:** on the phone, per user. It applies to the main currency only.
- **Main currency:** the base currency most of my groups use; on a tie, the first such group in the list; otherwise ZAR.
- **Which face opens:** "You owe" first, unless you owe nothing and are owed something.
- **All square:** the coin doesn't flip.
- **"You're owed" subline:** "across N groups".
- **Home layout:**
  - a greeting rather than a header title;
  - three groups, biggest balance first, with "See all".
- **Moved to Home:** the AI box (from the Groups tab) and the waiting-to-sync list.
- **Joining:** a "Join with an invite link" paste screen.
- **Tab icons:** drawn with `react-native-svg`, not an icon library.
- **Sleeping cat:** lies still.
- **Splash:** no custom splash screen.
- **Icon background:** peach, as in the approved render.

## Done when

- The tests above pass, and the existing mobile tests still pass.
- On a rebuilt dev client on Android, in light and dark mode:
  - the tab bar works, and links into groups, invites, drafts, tables and notifications still open;
  - Home shows the coin and it flips;
  - a brand-new account sees the first-sign-in state;
  - the icon reads at home-screen size;
  - Home works offline from cache.
