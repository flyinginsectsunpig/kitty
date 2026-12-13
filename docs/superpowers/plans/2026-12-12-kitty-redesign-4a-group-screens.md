# Kitty redesign, piece 4a: the group screens in the app, implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every group screen in the app the approved look: the group's own colour, one clear balance with a cat that fits the
situation, a top and bottom bar that react to scrolling, a coin when an expense is saved, a paw stamp when a payment is, and
plain-English activity.

**Architecture:** What a screen says is worked out by small pure functions (`src/groups/*.ts`, `packages/core/src/activity.ts`),
tested without rendering. One `GroupPage` component draws the coloured top, the tabs and the scrolling for all four tabs. The coin
and the stamp are small state hooks that only start from a save that succeeded, and always end on the true figures.

**Tech Stack:** Expo 58, React Native 0.88, expo-router, `react-native-svg`, React Native's `Animated`; Jest with
`expo-router/testing-library`; Vitest for `packages/core` and web; Blender 2D curves for the art.

**Spec:** `docs/superpowers/specs/2026-12-12-kitty-redesign-4a-group-screens-design.md`. Approved mockups:
`docs/design/group-screens/*.html`. The spec wins where they differ.

## Global Constraints

- **Dependencies:** none new. **No server or API change.**
- **Band colours** (light band / dark band / light accent / dark accent): sky `#e0f2fe` `#0c2d44` `#0369a1` `#7dd3fc`; violet
  `#ede9fe` `#2c1f57` `#6d28d9` `#c4b5fd`; pink `#fce7f3` `#451a36` `#be185d` `#f9a8d4`; indigo `#e0e7ff` `#1f2960` `#4338ca`
  `#a5b4fc`; teal `#d3f4f1` `#0b3a3a` `#0f766e` `#5eead4`.
- **Money on a band:** light mode owed is `#166534`; everything else uses the theme's `owes` and `owed`. All text on a band is at
  least 4.5:1.
- **Dark mode** never uses a darkened orange or brown. Buttons stay `#ea580c` with white text.
- **Figures** are exact, never count up or down, are never covered by the cat, and never add two currencies together.
- **Motion** is skipped when the phone's "remove animations" is on, never loops, and never blocks a tap. Finger-tracked motion uses
  only `transform` and `opacity` with `useNativeDriver: true`.
- **Coin:** about 1 s to the cat, 2 s in all. **Stamp:** about 1.5 s.
- **Copy, exact:** "You owe", "You're owed", "You're square", "Everyone's square", "Nothing to split yet", "Square", "Settle up",
  "Nobody owes anybody anything.", "Add the first expense", "Invite people", "Needs a connection", "Your share", "Not involved",
  "Older expenses", "petrol R600 with Sam…", "Tell Kitty", "Saved.", "Saved. It'll sync when you're back online.", "Mark as paid",
  "Paid", "All square", "Payment recorded.", "Payment deleted.", "Nothing to settle yet.", "Invite someone", "Add by name",
  "How people see you here", "On Kitty", "Not on Kitty yet".
- **Branch:** `claude/kitty-redesign-4`. Conventional commits, one per task at least, with no Claude credit of any kind. Never
  commit `apps/web/AGENTS.md` or `apps/web/next-env.d.ts` (the dev server edits them).
- **Commands:** mobile: `corepack pnpm test` and `corepack pnpm typecheck` in `apps/mobile`; core: `corepack pnpm test` in
  `packages/core`; web: `corepack pnpm test` and `corepack pnpm typecheck` in `apps/web`.
- **Existing tests** whose words or layout change are updated in the task that changes them, never deleted: each must still protect
  what its name says. Besides the files named in the tasks, the ones that open the Overview or its typing box are `ask`,
  `plain-entry`, `waiting-to-sync`, `review-leftovers`, `offline-cache-screens`, `offline-review-fixes`, `recurring` and `groups`.

## Review Focus

1. **The same payment coming up twice.** Sam owes R 50,00, it's marked paid, and later Sam owes R 50,00 again: the second payment
   must get a new settlement id, or the ledger replays the first and nothing is recorded (test in Task 9).
2. **A slow or failed reload after a save:** the coin must still land, the old balance stays, and the new one shows when it arrives.
   It must never show a blank or a half-changed page (test in Task 8).
3. **Leaving mid-animation** (back, another tab, the app in the background) and coming back: no coin plays again, and no card is
   stuck half-stamped (tests in Tasks 8 and 10).
4. **Long content:** a 60-character group name, an eight-figure amount, 20 members, the phone's largest text size. No figure is cut
   off or covered (tests in Tasks 4 and 5, by eye in Task 16).
5. **Closing Tell Kitty with a card waiting to be saved:** the card, the conversation and what was typed are all still there when
   it's opened again, and nothing was saved (test in Task 6).

## Files

| File (under `apps/mobile/src`) | Responsibility |
|---|---|
| `groups/colour.ts` | A group's colour from its id; money colours on a band |
| `groups/standing.ts` | My situation in a group, in words and figures; the rows of who owes whom |
| `groups/days.ts` | Expenses (and activity) grouped by day |
| `groups/GroupPage.tsx` | The band, title bar, faces, tabs, pinned bar and scrolling, for all four tabs |
| `groups/Hero.tsx`, `groups/GroupCat.tsx` | The big amount; the cat for a situation, and its reactions |
| `groups/DebtCard.tsx`, `groups/ExpenseDays.tsx` | The card under the amount; the expense list |
| `groups/BottomBar.tsx` | The typing box and +, folding, and the Tell Kitty panel |
| `groups/scroll.ts` | Pure: when the bottom bar folds, and the scroll ranges |
| `groups/justSaved.ts`, `groups/useSavedMoment.ts`, `groups/FlyingCoin.tsx` | The coin |
| `groups/Stamp.tsx`, `groups/TransferCard.tsx`, `groups/PaidList.tsx`, `groups/transfers.ts` | Settle up |
| `components/Icon.tsx` | Every small drawn icon |
| `components/FormTop.tsx` | The coloured top with a close button, for forms |
| `hooks/useReduceMotion.ts` | The phone's "remove animations" setting, live |

`components/GroupNav.tsx`, `BalanceSummary.tsx` and `ActionTile.tsx` are deleted once nothing uses them.

---

### Task 1: The group's colour, and the groups lists

**Files:** Create `src/groups/colour.ts`, `test/group-colour.test.ts`. Modify `src/components/GroupRow.tsx`, `test/groups.test.tsx`.

**Interfaces (produces):**
```ts
export type GroupColour = { name: "sky" | "violet" | "pink" | "indigo" | "teal"; light: Tint; dark: Tint };
export type Tint = { band: string; accent: string };
export const GROUP_COLOURS: readonly GroupColour[];            // in the order above
export function groupColour(groupId: string): GroupColour;     // case-insensitive
export type BandColours = Tint & { text: string; muted: string; owes: string; owed: string };
export function useBand(groupId: string): BandColours;         // for the phone's light or dark setting
```

- [ ] **Step 1: Failing tests** in `group-colour.test.ts`:
  - `"a group always gets the same colour, whatever the case of its id"`: equal for the id, its upper case, and a second call.
  - `"all five colours come up"`: 200 ids from `randomUUID()` give a `Set` of size 5, and no colour gets more than 40% of them.
  - `"every text on a band is readable"`: a WCAG contrast helper in the test; for each colour and mode, `accent`, `text`, `muted`,
    `owes` and `owed` against `band` are all `>= 4.5`.
  - in `groups.test.tsx`, `"a group's tile wears the group's colour"`: the row's `testID="group-tile"` has
    `backgroundColor === groupColour(id).light.band`.
- [ ] **Step 2: Run** `corepack pnpm test group-colour groups`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** `groupColour`: the 31-multiplier hash `Avatar` uses, over the lower-cased id, modulo 5. `GroupRow` draws
  its own 44 px rounded-square tile (radius 12) instead of `Avatar`; people keep `Avatar`.
- [ ] **Step 4: Run** the same command, then the whole mobile suite. Expected: PASS.
- [ ] **Step 5: Commit** `feat(mobile): each group gets its own colour`.

### Task 2: The new cat art

**Files:** Modify `docs/design/mascot/kitty_poses.py`, `export_svg.py`; `src/mascot/types.ts`, `src/mascot/CatArt.tsx`,
`src/home/Coin.tsx` (types only), `test/mascot.test.tsx`. Regenerate `src/mascot/art.generated.ts`. New renders `cat_tail.png`,
`cat_palm.png`, `cat_stamp.png`, `cat_box.png`.

**Interfaces (produces):**
```ts
export type ArtLayer = { viewBox: string; paths: ArtPath[] };
export type CoinLayer = ArtLayer & { coin: { cx: number; cy: number; r: number } };
// art: { peekHead, peekPaws, asleep }: CoinLayer (unchanged data)
//      { tail, palm, stampPaw, boxBack, boxHead, boxFront, asleepBody, asleepEar }: ArtLayer
```

- [ ] **Step 1: Failing tests** in `mascot.test.tsx`: extend the "real paths" test to every layer (at least 2 paths each; the coin
  check only for the three old ones); `"the box's three layers line up"` (same viewBox); `"the sleeping cat's two layers line up"`
  (same viewBox, and together they have as many paths as `asleep`).
- [ ] **Step 2: Run** `corepack pnpm test mascot`. Expected: FAIL on missing layers.
- [ ] **Step 3: Draw the poses** with the existing `K.line`, `K.shape` and `K.ellipse`, in the cat's colours and outline width:
  - `tail()`: one thick line with the mockup's curl (the path `M44 200 C40 130 118 132 124 74 C128 26 70 14 58 48 C52 70 78 78 86 62`
    in `1-scrolling-and-stamp.html`), open at the bottom so a card hides the end.
  - `palm()`: forearm from below, four toes, one large pad and four toe pads in `#fdba74`, as in `3-cats-and-coin.html`.
  - `stamp_paw()`: the back of a paw and forearm coming from the top right, three toe creases.
  - `box()`: cardboard `#d9a466`, inside `#a9743f`, flaps `#e6bb85`, tape `#efd0a4`, outline `#8f5f30`, with `K.head` inside. The
    three layers are told apart by group names `BoxBack`, `BoxHead`, `BoxFront`.
- [ ] **Step 4: Export.** Extend `export_svg.py` for the new layers. Run `blender --background --python kitty_poses.py`, then
  `export_svg.py`. Expected: `git diff --stat` shows `peekHead`, `peekPaws`, `asleep` and `cat.ftl` unchanged. If Blender's float
  output touches them, keep the old text for those.
- [ ] **Step 5: Run** the mobile suite and typecheck. Expected: PASS.
- [ ] **Step 6: Look at** the four renders beside the mockups at the size they'll be used (about 130 px wide), light and dark. Fix
  what looks off.
- [ ] **Step 7: Commit** `feat(mascot): tail, raised paw, stamping paw and box`.
- [ ] **Step 8: STOP. Show the owner the four renders** and wait for their OK. Nothing uses the art before that.

### Task 3: What a group says (pure)

**Files:** Create `src/groups/standing.ts`, `src/groups/days.ts`, `test/group-standing.test.ts`, `test/group-days.test.ts`.

**Interfaces (produces):**
```ts
export type Tone = "owes" | "owed";
export type StandingKind = "owe" | "owed" | "mixed" | "square" | "allSquare" | "nothing";
export type Standing = {
  kind: StandingKind;
  lines: { label: string; amount: string; tone: Tone }[]; // the big line; two for "mixed"; none when square or nothing
  title: string | null;  // "You're square" | "Everyone's square" | "Nothing to split yet"
  under: string | null;  // "from Sam" | "from 3 people" | "and €20,00"; joined with " · "
  small: { text: string; tone: Tone | "square" } | null; // for the pinned bar
  spoken: string;        // "Your balance: you owe R 510,00"
};
export function standing(i: { balances: BalancesDto; baseCurrency: string; meId: string; nameOf: (id: string) => string; hasExpenses: boolean }): Standing;
export type DebtRow = { key: string; name: string; text: string; amount: string };
/** Every simplest payment, mine first; empty for one that is already the headline. */
export function debtRows(i: { balances: BalancesDto; meId: string; nameOf: (id: string) => string; standing: Standing }): DebtRow[];
export type Day<T> = { day: string; title: string; items: T[] };
export function byDay<T>(items: readonly T[], dayOf: (item: T) => string, today: string): Day<T>[]; // title from friendlyDay
```

- [ ] **Step 1: Failing tests.** `group-standing.test.ts`, one per row of the spec's table in §3, with exact strings (match spaces
  with `\s`):
  - one payment from me → label "You owe Sipho", no debt rows for it; two payees → "You owe", both listed first.
  - owed by one → under "from Sam"; by three → "from 3 people".
  - owing in two currencies: base currency big, under "and €20,00"; with no base balance, the first currency is big; owed by two in
    two currencies → under "from 2 people · and €20,00".
  - owing in one and owed in another → `mixed`, two lines with their own tones, and `small` is the base currency's line.
  - my net is zero, others owe → `square`, `small` "Square", others' rows present.
  - all zero with expenses → `allSquare`; no currencies and no expenses → `nothing`, `small` null.
  - `spoken` for each, in today's `BalanceSummary` words; `square` and `allSquare` say "settled up".
  - rows read "You owe Lerato", "Sam owes you", "Lerato owes Sipho", in the order me paying, me receiving, others.

  `group-days.test.ts`: groups in the order given; "Today", "Yesterday", "20 Nov"; a day split across two pages that are joined
  before the call is one group; an empty list gives `[]`.
- [ ] **Step 2: Run** `corepack pnpm test group-standing group-days`. Expected: FAIL, modules not found.
- [ ] **Step 3: Implement** both files. Nets come from `currencies[].members`, people from `currencies[].transfers`.
- [ ] **Step 4: Run** again. Expected: PASS.
- [ ] **Step 5: Commit** `feat(mobile): work out what a group's overview says`.

### Task 4: The coloured top on all four tabs

**Files:** Create `src/groups/GroupPage.tsx`, `src/components/Icon.tsx`, `src/hooks/useReduceMotion.ts`, `test/group-page.test.tsx`.
Modify `groups/[id]/_layout.tsx`, `index.tsx`, `settle.tsx`, `members.tsx`, `activity.tsx`. Delete `components/GroupNav.tsx`.

**Interfaces (produces):**
```tsx
export type GroupTab = "" | "/settle" | "/members" | "/activity";
export function GroupPage(p: { tab: GroupTab; children: ReactNode; onRefresh?: () => void; refreshing?: boolean;
  hero?: ReactNode; small?: Standing["small"]; footer?: ReactNode; scrollRef?: RefObject<ScrollView | null>;
  onScrollY?: (y: number, contentHeight: number, viewHeight: number) => void }): JSX.Element;
export function useReduceMotion(): boolean; // isReduceMotionEnabled, then "reduceMotionChanged"; false until known
export type IconName = "food" | "groceries" | "transport" | "accommodation" | "utilities" | "rent" | "entertainment" | "shopping"
  | "other" | "table" | "dice" | "gift" | "copy" | "pen" | "plus" | "minus" | "back" | "close" | "chevron" | "arrow" | "repeat"
  | "person" | "house" | "link" | "paw";
export function Icon(p: { name: IconName; color: ColorValue; size?: number }): JSX.Element; // TabIcon's style; "paw" is filled
```

- [ ] **Step 1: Failing tests** in `group-page.test.tsx`, on the People and Overview routes:
  - `"the top shows the group's name on its colour"`: `testID="group-band"` has the band colour, and the native header is off.
  - `"up to four faces, then how many more"`: 7 members → 4 avatars and "+3"; 4 members → 4 and no "+".
  - `"a long group name stays on one line"`: the title has `numberOfLines={1}`.
  - `"back goes to where you came from, or to your groups from a link"`: with history, `router.back`; opened directly,
    the path becomes `/groups`.
  - `"the tabs work as before"`: role `tab`, selected state, replacing (not stacking), and off when offline except Overview.
- [ ] **Step 2: Run** `corepack pnpm test group-page`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Layout: the title bar (with the status bar's inset) is a fixed view above an `Animated.ScrollView` that keeps
    `testID="screen"`; the tabs and `hero` are the scroll's first child, on the band colour. On the tabs without a hero, the tab row
    is in the fixed part instead.
  - `_layout.tsx`: `screenOptions` becomes a function of `route.name`: `headerShown: false` and `animation: "none"` for `index`,
    `settle`, `members`, `activity`; unchanged for the rest.
  - The icons are redrawn from the mockups' paths.
- [ ] **Step 4:** Move the four screens onto `GroupPage`, their content unchanged. **Run** the whole mobile suite and typecheck.
  Expected: PASS.
- [ ] **Step 5: Commit** `feat(mobile): group screens wear the group's colour`.

### Task 5: The Overview's answer, card and expenses

**Files:** Create `src/groups/Hero.tsx`, `GroupCat.tsx`, `DebtCard.tsx`, `ExpenseDays.tsx`. Modify `groups/[id]/index.tsx`,
`test/group-home.test.tsx`, and the Overview tests listed in Global Constraints. Delete `BalanceSummary.tsx`, `ActionTile.tsx`.

**Interfaces (produces):**
```tsx
export function Hero(p: { standing: Standing; band: BandColours; cat: ReactNode | null }): JSX.Element;
export type CatKind = "tail" | "palm" | "box" | "asleep";
export const catFor: Record<StandingKind, CatKind>; // owe, mixed: tail; owed: palm; square, allSquare: asleep; nothing: box
export type CatHandle = { react: () => void };      // Task 8 fills it in
export const GroupCat: ForwardRefExoticComponent<{ kind: CatKind } & RefAttributes<CatHandle>>;
export function DebtCard(p: { standing: Standing; rows: DebtRow[]; groupId: string; online: boolean }): JSX.Element;
/** Returns the scroll's direct children, so headings can stick: heading, card, heading, card… and which of them are headings. */
export function expenseDayBlocks(p: { expenses: ExpenseDto[]; today: string; litId?: string | null }): { nodes: ReactElement[]; headings: number[] };
export function useExpensePages(groupId: string, first: { items: ExpenseDto[]; nextCursor: string | null }):
  { items: ExpenseDto[]; more: (() => void) | null; busy: boolean; error: string | null };
```

- [ ] **Step 1: Failing tests** in `group-home.test.tsx`. Rewrite the balance tests to the new words, and add:
  - `"one person owes one person: said once"`: "You owe Sam" and the amount appear once, with no row repeating it.
  - `"the cat fits the situation"`: `testID="cat-tail"`, `"cat-palm"`, `"cat-asleep"`, `"cat-box"` for owe, owed, square, nothing.
  - `"Settle up shows only when I'm in it, and needs a connection"`: present for owe and owed, absent for square, disabled offline
    with "Needs a connection".
  - `"more than four debts fold, and open in place"`: 7 rows → 4 and "and 3 more"; pressing shows all 7 without navigating.
  - `"a new group offers its first steps"`: "Add the first expense", "Invite people".
  - `"expenses are grouped by day"`: one card per day; "You paid R 100,00"; "Your share" with the amount; "Not involved"; "2 people
    paid…".
  - `"a day split across two pages is one card"`: press "Older expenses"; the day's heading appears once.
  - `"bills being split and repeats say what they did before"`: "open · you're hosting", and the schedule in words.
  - `"an amount too long for the cat drops the cat"`: R 98 765 432,10 → no `cat-*`, the amount on one line with `adjustsFontSizeToFit`.
- [ ] **Step 2: Run** `corepack pnpm test group-home`. Expected: FAIL on the new words.
- [ ] **Step 3: Implement.** Order under the card: offline note, waiting to sync, three round buttons, bills, repeats, days, older.
  - Amount 48 px bold, `minimumFontScale` so it stops at 24 px; the cat is dropped at 14 or more characters. Cat sizes as in the
    mockups; the card overlaps the band by 26 px and covers the cat's lower end.
  - `PlainEntry` stays where it is until Task 6, and "About ZAR in total" until Task 9.
  - Expenses from older pages live in the screen (`useExpensePages`), starting over when the first page changes, as today.
- [ ] **Step 4: Run** the whole suite and typecheck. Expected: PASS.
- [ ] **Step 5: Commit** `feat(mobile): one clear balance and a cat for each situation`.

### Task 6: The bottom bar and Tell Kitty

**Files:** Create `src/groups/BottomBar.tsx`, `test/support/tell-kitty.ts`, `test/bottom-bar.test.tsx`. Modify
`components/PlainEntry.tsx`, `groups/[id]/index.tsx`, and the tests that type into the box on the Overview.

**Interfaces (produces):**
```tsx
export function BottomBar(p: { groupId: string; online: boolean; folded: boolean; onChanged: () => void; onSaved: () => void }): JSX.Element;
// PlainEntry gains:
//   active?: boolean      focus the field each time this turns true
//   onSaved?: () => void  an expense was saved into `groupId`: called instead of opening that group's page
export async function openTellKitty(): Promise<void>; // test helper: presses the closed box
```

- [ ] **Step 1: Failing tests** in `bottom-bar.test.tsx`:
  - `"the box opens Tell Kitty with the AI notice"`; `"+ opens Add an expense"`.
  - `"closing keeps what was typed, the conversation and an unsaved card"`: close with × and with the hardware back button
    (`BackHandler`); reopen; all still there; no POST was made.
  - `"saving an expense in it closes the panel"`: stays on the same group's page, and `onSaved` is called once.
  - `"an expense for another group opens that group"`, as today.
  - `"a recorded payment stays in the panel with its message"` (the existing reload test moves here).
  - `"offline the box is off and + still works"`.
- [ ] **Step 2: Run** `corepack pnpm test bottom-bar`. Expected: FAIL.
- [ ] **Step 3: Implement.** The panel is a view inside the screen, not a `Modal` (which drops its contents when hidden): kept mounted,
  hidden with `display: "none"` and from screen readers while closed, over a dimmed backdrop, lifted by the keyboard
  (`KeyboardAvoidingView`). `folded` only changes the look: the round + with the box hidden.
- [ ] **Step 4: Run** the whole suite and typecheck. Expected: PASS.
- [ ] **Step 5: Commit** `feat(mobile): type to Kitty from the bottom of the group`.

### Task 7: Scrolling

**Files:** Create `src/groups/scroll.ts`, `test/group-scroll.test.tsx`. Modify `GroupPage.tsx`, `Hero.tsx`, `GroupCat.tsx`,
`BottomBar.tsx`, `index.tsx`.

**Interfaces (produces):**
```ts
export type Fold = { folded: boolean; from: number }; // `from`: where the current direction started
export const OPEN: Fold;                              // { folded: false, from: 0 }
export function nextFold(prev: Fold, y: number, contentHeight: number, viewHeight: number): Fold;
```
Folds after 24 px down, opens after 24 px up, always open at `y <= 8` or when the content is less than 80 px taller than the view.
Bouncing past the end (`y > contentHeight - viewHeight`) changes nothing.

- [ ] **Step 1: Failing tests** in `group-scroll.test.tsx`: `nextFold` down 23 and 24, up 24, a jitter of ±10, the top, a short page,
  and past the end. Rendered, with `fireEvent.scroll`: the bar folds and unfolds; with "remove animations" on it stays open and the
  cat has no scroll transform; `testID="small-amount"` holds "R 50,00" for owe, "Square" for square, and is absent for a new group;
  the `stickyHeaderIndices` point at the day headings, also after "Older expenses"; a screen reader finds the balance once (the small
  amount is hidden from it).
- [ ] **Step 2: Run** `corepack pnpm test group-scroll`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - One `Animated.Value` from `Animated.event` with the native driver, and a JS `listener` for the fold.
  - As the hero's amount goes under the bar, over 40 px: small amount `opacity` 0→1 and `translateY` 10→0, faces `opacity` 1→0.
  - The cat moves down by its own height over the first 110 px, clipped at the card's top edge. Both clamp.
  - Fold: a 200 ms `Animated.timing` between the two looks.
  - With "remove animations": the small amount's opacity switches at the same point, with no movement.
- [ ] **Step 4: Run** the whole suite and typecheck. Expected: PASS.
- [ ] **Step 5: By eye on the emulator** (a group with 60 expenses, light and dark): slow drag, fling, reverse mid-way, pull to refresh.
  Compare with `1-scrolling-and-stamp.html`.
- [ ] **Step 6: Commit** `feat(mobile): a group page that reacts to scrolling`.
- [ ] **Step 7: STOP. Ask the owner to try it on the emulator**, and settle the feel before going on.

### Task 8: The coin

**Files:** Create `src/groups/justSaved.ts`, `useSavedMoment.ts`, `FlyingCoin.tsx`, `test/saved-moment.test.tsx`. Modify
`expenses/new.tsx`, `PlainEntry.tsx`, `GroupCat.tsx`, `WaitingToSync.tsx`, `index.tsx`, `test/offline-save.test.tsx`.

**Interfaces (produces):**
```ts
export type SavedExpense = { groupId: string; expenseId: string; amountMinor: number; currency: string; queued: boolean };
export function noteSaved(e: SavedExpense): void;                      // in memory, like plain-entry/handOver.ts
export function takeSaved(groupId: string): SavedExpense | null;       // once; another group's is dropped
export function useSavedMoment<T>(i: { groupId: string; data: T | null; reduceMotion: boolean }): {
  shown: T | null;            // what the page draws: the old data while the coin is in the air, else the newest
  coin: SavedExpense | null;  // draw FlyingCoin
  litId: string | null;       // the row to light up; clears itself after 2 s
  check: () => void;          // takeSaved: on focus, and from BottomBar's onSaved
  landed: () => void;
  cancel: () => void;         // scrolled away, blurred or unmounted: straight to the newest data
};
// WaitingToSync gains litId?: string | null: lights that row and shows "Saved. It'll sync when you're back online."
```

- [ ] **Step 1: Failing tests** in `saved-moment.test.tsx`, with fake timers:
  - `"the old balance stays until the coin lands"`: new data arrives in flight → `shown` is old; after `landed` → new.
  - `"a slow reload"`: lands first → `shown` stays old, then changes when the data arrives. `"a failed reload"`: stays old, the page's
    usual error shows, and the coin is gone.
  - `"it plays once"`: `check` twice, or leaving and coming back → no second coin. `"leaving mid-flight"` → `cancel`, newest data.
  - `"arriving with the new balance already loaded"` (from Home): coin, and `shown` never goes back.
  - `"offline"`: the coin plays, the balance is unchanged, the row in Waiting to sync is lit with its line, and `Alert.alert` isn't
    called (the old offline test is rewritten to this).
  - `"remove animations"`: `coin` is always null, `shown` is the newest, `litId` is set.
  - `"an expense dated last week lights up under its own day"`, and one that isn't on the first page lights nothing and breaks nothing.
  - `"no coin for an edit, a delete, a repeat, a payment or a refused save"`.
  - `"the coin shows the whole amount exactly and is hidden from screen readers; 'Saved.' and then the new balance are announced"`.
- [ ] **Step 2: Run** `corepack pnpm test saved-moment offline-save`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Call `noteSaved` in `expenses/new.tsx` after a one-off save (with `queued` when it was queued) and in `PlainEntry` after its save.
  - On a coin: scroll to the top without animation, wait for the page's first data, then fly (84 px coin, 1 s, arc 70 px high, ending at
    the cat at 0.65 scale), then `GroupCat.react()`: tail ±4°, palm dips 20 px, the ear lifts 12°, the boxed head rises 34 px. Then the
    figures cross-fade over 450 ms; if the `CatKind` changed, the old cat ducks and the new one rises. No cat on the page (a very long
    amount): the coin fades where the cat would be.
  - The lit row: the band colour fading out over 1.9 s. Nothing else on the page waits for any of it.
- [ ] **Step 4: Run** the whole suite and typecheck. Expected: PASS.
- [ ] **Step 5: By eye** against `3-cats-and-coin.html`: all four cats, from the form, from Tell Kitty, from Home, offline, and with
  "remove animations" on.
- [ ] **Step 6: Commit** `feat(mobile): a saved expense drops to the cat as a coin`.

### Task 9: Settle up's cards and Paid list

**Files:** Create `src/groups/transfers.ts`, `TransferCard.tsx`, `PaidList.tsx`, `test/group-transfers.test.ts`. Modify `settle.tsx`,
`index.tsx` (drop the converted total), `test/settle.test.tsx`, `test/group-home.test.tsx`.

**Interfaces (produces):**
```ts
export type Transfer = Schemas["TransferDto"] & { currency: string };
export function sortedTransfers(b: BalancesDto, meId: string): Transfer[];                     // mine, owed to me, the rest
export function transferKey(t: Transfer, paidBefore: Readonly<Record<string, number>>): string; // pair, currency, amount, times paid
```
`TransferCard` props: `{ transfer, reloads: number, onPaid: (settlementId: string) => void }`. It keeps today's whole behaviour; only
its looks change.

- [ ] **Step 1: Failing tests.** `group-transfers.test.ts`: the order; the key changes with the amount and with `paidBefore`.
  `settle.test.tsx`, with today's tests kept and reworded ("You pay Sam" and the amount are now two texts; "Recent payments" is "Paid"):
  - `"paying the same amount to the same person again records a second payment"`: pay; balances return the identical transfer; pay
    again → two POSTs with different `id`s and different keys.
  - `"another card keeps its ticks and typed rate when one is paid"`.
  - `"after deleting a payment the open items are fetched again, and ticks on items that are gone are dropped"`.
  - `"only payments I make have the orange button"`.
  - `"a paid row opens to what it was for and Delete"`: nothing but the row until pressed; then "for: Uber" and Delete.
  - `"About ZAR in total is on Settle up, not on the Overview"`: today's three assertions, moved.
  - `"a group with nothing in it says Nothing to settle yet."`: no currencies and no payments.
- [ ] **Step 2: Run** `corepack pnpm test group-transfers settle`. Expected: FAIL.
- [ ] **Step 3: Implement.** `round` goes; `reloads` makes `useOpenItems` fetch again without clearing. Copy becomes an icon button
  labelled "Copy payment details".
- [ ] **Step 4: Run** the whole suite and typecheck. Expected: PASS.
- [ ] **Step 5: Commit** `feat(mobile): Settle up in the new look`.

### Task 10: The paw stamp

**Files:** Create `src/groups/Stamp.tsx`, `test/stamp.test.tsx`. Modify `TransferCard.tsx`, `settle.tsx`, `transfers.ts`.

**Interfaces (produces):**
```tsx
export function PaidStamp(p: { onDone: () => void; reduceMotion: boolean }): JSX.Element; // paw down, stamp left, paw up
export function AllSquare(p: { land: boolean }): JSX.Element;                             // land: animate in; otherwise still
export type Stamping = { transfer: Transfer; key: string; settlementId: string; at: number };
export function withStamping(latest: Transfer[], stamping: Stamping[]): Transfer[];       // stamped cards stay put until done
```

- [ ] **Step 1: Failing tests:**
  - `"the stamp comes only after the payment is saved"`: the POST pending → no stamp; resolved → "Paid" on the card.
  - `"a refused payment shows its error and no stamp"`.
  - `"the card stays until the stamp is done, then the payment is in Paid, never in both"`: the reload arrives early; the new payment is
    left out of the list until `onDone`.
  - `"another payment can be marked while one is being stamped"`.
  - `"the last one lands All square"`: `AllSquare` with `land`; opening a square group → without.
  - `"remove animations: the stamp shows still, then the list updates"` (600 ms).
  - `"leaving mid-stamp and coming back shows the plain list"`.
  - `"screen readers hear Payment recorded."`
- [ ] **Step 2: Run** `corepack pnpm test stamp settle`. Expected: FAIL.
- [ ] **Step 3: Implement:** paw in 350 ms, press 120 ms, lift 350 ms, hold 350 ms, the card folds in 300 ms (measured height; layout
  animation in JS is fine here). The stamp sits at the left, clear of the amount, in the theme's `owed` green.
- [ ] **Step 4: Run** the whole suite and typecheck. Expected: PASS. **By eye** against `1-scrolling-and-stamp.html`.
- [ ] **Step 5: Commit** `feat(mobile): the paw stamps a payment as paid`.

### Task 11: People

**Files:** Modify `members.tsx`, `test/members.test.tsx`.

- [ ] **Step 1: Failing tests.** Reword today's five members tests to the new buttons ("Invite someone", "Add by name" then the name box,
  a pen then Save), and add: `"each person says whether they're on Kitty"` ("You", "On Kitty", "Not on Kitty yet"); `"Cancel puts my
  details back"`; `"changing one detail sends the other unchanged"` (the PATCH body has both fields); `"an empty name is refused"`
  ("Your name can't be empty.").
- [ ] **Step 2: Run** `corepack pnpm test members`. Expected: FAIL.
- [ ] **Step 3: Implement** to the spec's §7. One pen open at a time.
- [ ] **Step 4: Run** the suite. Expected: PASS.
- [ ] **Step 5: Commit** `feat(mobile): People in the new look`.

### Task 12: Activity in everyday English (app and web)

**Files:** Modify `packages/core/src/activity.ts`, `roulette.ts`, their tests, `apps/web/src/app/groups/[id]/activity/page.tsx`,
`apps/mobile/.../activity.tsx`, `test/group-home.test.tsx`, `test/roulette.test.tsx`, `e2e/tests/roulette.spec.ts`.

**Interfaces (produces):**
```ts
export type ActivityIcon = "added" | "changed" | "deleted" | "payment" | "person" | "repeat" | "group" | "spin" | "link" | "bill";
export type ActivityLine = { parts: { text: string; strong?: true }[]; detail: string | null; icon: ActivityIcon };
export type ActivityPeople = { meUserId: string | null; members: readonly { id: string; displayName: string; userId: string | null }[] };
export function activityLine(a: ActivityEntry, people: ActivityPeople): ActivityLine | null; // null: not shown
export function activityText(line: ActivityLine): string;
```
`activitySentence` and `describeActivity` go. `spinActivity` stays, with its new first line.

- [ ] **Step 1: Failing tests** in `activity.test.ts`: one for every row of the spec's §7 table, with the exact new words, through
  `activityText`. Also:
  - a payment I received: "Lerato paid you R 790,00"; recorded by a third person: "(recorded by you)" or "(recorded by Zee)"; by either
    of the two people: nothing added.
  - an unknown member id: "Zee recorded a payment, R 510,00". An unknown currency drops the amount. No snapshot: "Zee updated expense".
  - my own name changed: "You changed your name to Zed"; someone else's details: "Zee changed Gran's details".
  - table bills: created → "Zee started splitting a bill: Dinner"; updated with `after.status === "cancelled"` → "Zee cancelled a bill
    being split"; every other update → `null`.
  - a spin: "Who pays? Lerato pays. Spun by Sam", with today's second line as `detail`.
  - an unknown type still gives a sentence.
- [ ] **Step 2: Run** `corepack pnpm test` in `packages/core`. Expected: FAIL.
- [ ] **Step 3: Implement**, then both pages. The app groups by the phone's local day (`byDay`) with the time on each line, the actor's
  `Avatar` with the small icon (a green `paw` for payments). Web keeps its list and shows `activityText`, plus `detail`.
- [ ] **Step 4: Run** core, mobile and web tests and typechecks; update the e2e text. Expected: PASS. Check web's Activity page on the
  local stack.
- [ ] **Step 5: Commit** `feat: activity in everyday English`.

### Task 13: The expense form

**Files:** Create `src/components/FormTop.tsx`. Modify `ExpenseForm.tsx`, `CurrencyPicker.tsx`, `DateField.tsx`, `expenses/new.tsx`,
`groups/[id]/_layout.tsx` (no native header on the forms), `test/expense-form.test.tsx`, `test/date-field.test.tsx`,
`test/offline-save.test.tsx`.

**Interfaces (produces):**
```tsx
export function FormTop(p: { groupId: string; title: string; onClose: () => void; children?: ReactNode }): JSX.Element;
// ExpenseForm: `stickySubmit` goes (always sticky). New: title: string; onClose: () => void; after?: ReactNode (below the fields);
//   note?: string (above the fields).
```

- [ ] **Step 1: Failing tests.** Keep every test in the file, with today's labels where they remain ("What was it for?", "Amount",
  "Date", "You amount"), and:
  - "More options" becomes `"Date, Category and Repeat say what's chosen, and open in place"`: "Category: Other" → press → "Groceries" →
    the row reads "Category: Groceries" and has closed.
  - `"the icon follows the category"`; `"currency is a pill that opens the list"` ("Currency: ZAR").
  - `"a saved amount opens with a comma"`: 30000 → "300,00", and exact splits too; saving it unchanged sends `amountMinor: 30000`.
  - `"a repeat can have an end date, and lose it"`.
  - `"a problem shows above Save, in today's words"`.
- [ ] **Step 2: Run** `corepack pnpm test expense-form`. Expected: FAIL.
- [ ] **Step 3: Implement** to the spec's §8. The comma is put in by the app's form (the `.` of `amount`, and of `value` when the method is
  `exact`), not in `packages/core`. `autoFocus` on the amount only when it's empty. `DateField` becomes a row with an `Icon`, no emoji.
- [ ] **Step 4: Run** the whole suite and typecheck. Expected: PASS. **By eye** against `2-other-screens.html`.
- [ ] **Step 5: Commit** `feat(mobile): adding an expense starts with the amount`.

### Task 14: Editing, repeating expenses and New group

**Files:** Modify `expenses/[expenseId].tsx`, `recurring/[scheduleId].tsx`, `groups/new.tsx`, `test/expense-form.test.tsx`,
`test/recurring.test.tsx`, `test/groups.test.tsx`.

- [ ] **Step 1: Failing tests:** edit, itemized, delete, pause, resume and stop tests as today, on the new top, with Save below the scrolling
  part; `"a new group already wears its colour"`: the band matches `groupColour` of the `id` that is POSTed.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** with `FormTop`. Delete, Pause or Resume, and "Stop repeating" go in `after`.
- [ ] **Step 4: Run** the whole suite and typecheck. Expected: PASS.
- [ ] **Step 5: Commit** `feat(mobile): editing, repeating and new-group forms match`.

### Task 15: Clean up

- [ ] **Step 1:** Delete what nothing imports any more (`GroupNav`, `BalanceSummary`, `ActionTile`, unused styles and props). Check with
  `grep -rn` for each name; the app's `TabIcon`, `Chips` and `Screen` stay.
- [ ] **Step 2: Run** `corepack pnpm test` and `corepack pnpm typecheck` at the repo root. Expected: PASS.
- [ ] **Step 3: Commit** `refactor(mobile): drop the old group components`.

### Task 16: By eye, on the emulator

- [ ] **Step 1:** Against the local stack, in light and dark: every screen in the spec beside its mockup, and each of the six situations.
- [ ] **Step 2:** The spec's "Done when" list: 60 expenses; the coin and the stamp with animations on and removed; the largest text size;
  a 60-character name, R 98 765 432,10 and 20 members; offline from the saved copy; a push link, a `/d/…` link and a group link.
- [ ] **Step 3:** TalkBack's reading of the Overview: the balance once, the coin never, "Saved." and the new balance after a save.
- [ ] **Step 4:** Fix what's found, test first, one commit per fix. Then the whole-branch review, and the owner tries it.
