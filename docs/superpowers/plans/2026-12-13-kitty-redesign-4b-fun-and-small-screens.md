# Kitty redesign, piece 4b: the fun and small screens in the app, implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Splitting a bill starts with the camera and one orange button leads the way, "Who pays?" becomes a draw out of a paper bag, and
the eight small screens get the new look with less typing.

**Architecture:** What each screen says is worked out by small pure functions (`src/table/stage.ts`, `src/table/tip.ts`,
`src/who-pays/timeline.ts`, …), tested without rendering. The host's slip is one component that works the same before and after the bill
exists: it starts on a local draft with the id the bill will have, and the bill is only created by the first photo or item. The server's
own status drives the split panel: the panel is up exactly while the bill is locked.

**Tech Stack:** Expo 58, React Native 0.88, expo-router, `react-native-svg`, React Native's `Animated`; `expo-clipboard` and
`expo-image-picker` (already installed); Jest with `expo-router/testing-library`; Vitest for `packages/core`; Blender 5.2 curves for the art.

**Spec:** `docs/superpowers/specs/2026-12-13-kitty-redesign-4b-fun-and-small-screens-design.md`. Its first table says which mockup in
`docs/design/fun-screens/` each screen follows. The spec wins where they differ.

## Global Constraints

- **Dependencies:** none new. **No server or API change.** Wrapped and the website keep their look; the website only gets the one changed
  notification label.
- **Colours:** Who pays? and both table screens use the group's band (`useBand`). Small screens use the sky band, `#e0f2fe`, dark `#0c2d44`.
  Dark mode never uses a darkened orange or brown. Buttons stay `#ea580c` with white text. Text is at least 4.5:1.
- **Figures** are exact, in tabular figures, never counted up, never covered by the cat.
- **Motion** is skipped when `useReduceMotion()` is true, never loops, and never makes anyone wait: a tap skips the draw.
- **Copy** is the spec's, word for word. Where it says "today's", reuse the existing string. `SCAN_PRIVACY_NOTE` is shown unchanged.
- **Every screen** has its title on the band, and a back arrow unless it's a tab (Me) or signed out.
- **Branch:** `claude/kitty-redesign-4b`, one PR. Conventional commits, at least one per task, with no Claude credit of any kind. Stage named
  files only. Never commit `apps/web/AGENTS.md`, `apps/web/next-env.d.ts`, `docs/design/fun-screens/2-wrapped.html`, or a photo of a till slip.
- **Commands:** mobile: `corepack pnpm test` and `corepack pnpm typecheck` in `apps/mobile`; core: `corepack pnpm test` in `packages/core`;
  web: `corepack pnpm test` and `corepack pnpm typecheck` in `apps/web`.
- **Existing tests** whose words or layout change are updated in the task that changes them, never deleted: each must still protect what its
  name says. Besides the files named in the tasks, `smoke`, `dark-mode`, `large-text` and `review-leftovers` render these screens.

## Review Focus

1. **A double tap on "Split".** The panel rises with Confirm where Split was. A second tap in the same place must not save the split before
   anyone has read it (test in Task 8).
2. **Creating the bill lands but its reply is lost,** and the host taps again: one bill, not two, and the photo or item goes to it (Task 6).
3. **Leaving while the photo is still uploading, and the upload then fails:** no empty bill is left in the group (Task 8).
4. **The bill is confirmed or cancelled somewhere else** (the host also has the website open) while the slip is on screen: the app says what
   happened and offers the way back, with no button that can't work (Task 8).
5. **A currency without cents** (R 1 000 is 100 000 minor units, ¥1 000 is 1 000): tips, limit steps and amounts in boxes are right (Tasks 5,
   12 and 13).

## Files

| File (under `apps/mobile/src`) | Responsibility |
|---|---|
| `components/BandPage.tsx` | A coloured top with back arrow and title, a scrolling page, a fixed bottom. Every screen in this plan uses it |
| `components/Sheet.tsx` | A panel raised from the bottom, closed by ×, the backdrop or the phone's back button |
| `components/RoundButton.tsx` | The round button taken out of `groups/RoundActions.tsx`, with a `lit` (orange) state |
| `lib/amount.ts` | An amount as it's written in a box: "100,00" |
| `who-pays/fish.ts`, `Fish.tsx` | A fish's colour, size and label; the fish itself |
| `who-pays/timeline.ts`, `Draw.tsx` | When each part of the draw happens; the bag and the cat |
| `table/name.ts`, `table/tip.ts`, `table/stage.ts`, `table/scan.ts` | Pure: the made-up name, the tip, the orange button, the second photo's question |
| `table/keptScan.ts` | Remembers "Keep mine" on the phone |
| `table/useHostBill.ts` | The draft, creating the bill, and everything the host can do to it |
| `components/table/Slip.tsx` | The paper slip with its lines, charges and total, for the host and friends |
| `components/table/HostTable.tsx` | The host's screen: empty slip, stages, done |
| `components/table/{ItemSheet,OptionsSheet,TipRow,CodeSheet,SplitSheet,BowlDone}.tsx` | Its panels, the tip row, and the cat at its bowl |
| `components/table/ClaimTable.tsx` | A friend's screen |
| `invites/Envelope.tsx` | The envelope, closed or with its letter out |
| `home/CoinDisc.tsx`, `home/limitSteps.ts` | The coin's face taken out of `Coin.tsx`; how far − and + move |
| `notifications/summary.ts`, `personal/payday.ts` | "Phone only"; "25th" and the payday line |

`ItemList.tsx`, `JoinQr.tsx` and `ReceiptScan.tsx` are replaced by the files above and deleted in Tasks 7 to 9 (`tableLink` moves to
`table/link.ts`).

## Order

Tasks 1 and 2 each end with the owner. **Task 1 only holds up Tasks 5 to 9, and Task 2 only holds up the steps that draw its art.** While
waiting for photos or an answer, do Tasks 3, 10 (without its cat), 11, 12 (without its bell), 13 and 14.

---

### Task 1: How fast and how right is the scan?

**Files:** none committed. Photos and notes go in the scratchpad.

- [ ] **Step 1: Ask the owner for 2 or 3 photos of till slips,** one long and one crumpled.
- [ ] **Step 2: Time each one** on the local Aspire stack with the test user. Through the API, as the app does it: create a bill, `POST …/scans`, `PUT`
  the photo to the upload URL, `POST …/scans/{id}/uploaded`, then poll the bill every 250 ms. Run every photo three times. The time that
  counts is from sending the photo to `scan.status` leaving `parsing`.
- [ ] **Step 3: Report a table to the owner:** photo, seconds (three runs), lines on the paper, lines right, lines to fix, total right or not.

  Expected: usually 10 seconds or less, and most slips need no fixing. **If not, stop and talk to the owner before Task 5.**

### Task 2: The art

**Files:**
- Modify: `docs/design/mascot/kitty_poses.py`, `docs/design/mascot/export_svg.py`, `apps/mobile/src/mascot/CatArt.tsx`
- Generate: `apps/mobile/src/mascot/art.generated.ts`, `docs/design/mascot/cat_{catch,icon,bell,bowl}.png`
- Test: `apps/mobile/test/mascot.test.tsx`

**Interfaces:**
- Produces, in `art`: one frame shared by `bagBack`, `catchHead`, `fishTail`, `fishBody`, `bagFront`; one shared by `iconBack` and `iconPaws`
  (`CoinLayer`s: the app draws the coin and its "R" between them); one shared by `collarCat` and `bell`; and `bowl`.
- Produces: `ArtPaths({ layer, tint }: { layer: ArtLayer; tint?: { from: string; to: string } })`. `tint` swaps one fill, so a fish can be any
  colour. The fish is drawn in `FISH = "#fdba74"`, exported from `mascot/CatArt.tsx`.

- [ ] **Step 1: Write the failing test.**

```tsx
test.each([["bagBack", "catchHead", "fishTail", "fishBody", "bagFront"], ["iconBack", "iconPaws"], ["collarCat", "bell"]] as const)(
  "%s and the parts drawn with it line up", (...parts) => {
    for (const p of parts) expect(art[p].paths.length).toBeGreaterThan(0);
    expect(new Set(parts.map((p) => art[p].viewBox)).size).toBe(1);
  });

test("a fish can be recoloured, and its outline stays", async () => {
  await render(<Svg><ArtPaths layer={art.fishBody} tint={{ from: FISH, to: "#93c5fd" }} /></Svg>);
  const drawn = JSON.stringify(screen.toJSON());
  expect(art.fishBody.paths.some((p) => p.fill === FISH)).toBe(true);
  expect(art.fishBody.paths.some((p) => p.stroke || (p.fill && p.fill !== FISH))).toBe(true);
  expect(drawn).not.toContain(FISH);
});
```

- [ ] **Step 2: Run it.** `corepack pnpm test mascot` → FAIL (`bagBack` isn't in `art`).
- [ ] **Step 3: Draw.** First delete lines 131 to 218 of `kitty_poses.py`: part (a) left a second, broken copy of nine functions there, which the
  good copies below override. Then add `catch()`, `bell()` and `bowl()` from the cat's own parts, drawn after the mockups
  (`2-the-name-comes-out.html` third phone, `6-the-small-screens.html`, `5-one-slip-that-leads.html`), and add them to `POSES`. `icon()` already exists.
  The fish has room on its side for a name; the cat's mouth closes over its middle-front; the bag's back and front leave the cat sitting inside.
- [ ] **Step 4: Export.** Add the layers to `export_svg.py` with the existing `layers()` helper, then run Blender's `--background --python export_svg.py`.
  Expected: `git diff --stat` shows `art.generated.ts` only gaining lines (no existing layer changes) and `cat.ftl` unchanged.
- [ ] **Step 5: Run** `corepack pnpm test mascot` → PASS, then the typecheck → clean.
- [ ] **Step 6: Show the owner** renders of all five next to their mockups, in light and dark. **Stop until they approve.** Redraw what they don't like.
- [ ] **Step 7: Commit** `feat(mobile): art for the draw, the bill and the small screens`.

### Task 3: The shared parts

**Files:**
- Create: `components/BandPage.tsx`, `components/Sheet.tsx`, `components/RoundButton.tsx`, `lib/amount.ts`
- Modify: `groups/RoundActions.tsx`, `groups/screenOptions.ts`, `groups/colour.ts`, `app/(app)/_layout.tsx`
- Test: `test/band-page.test.tsx` (new), `test/group-page.test.tsx`

**Interfaces:**
- Produces:
  - `BandPage({ band, title, onBack, right, big, children, footer, onRefresh, refreshing, scroll = true })`: `band: string`; `title: ReactNode` (a string
    gets `accessibilityRole="header"`); `onBack?: () => void`, no arrow without it; `big` is drawn on the band, and with it the first child
    overlaps the band's edge, as in `FormPage`.
  - `useGoBack(fallback: Href): () => void`: back, or `fallback` when the screen was opened from a link.
  - `Sheet({ title, open, onClose, children, footer })`: closed, it renders nothing. While it's up, what's behind it is hidden from screen readers.
  - `RoundButton({ icon, label, spoken, lit, disabled, onPress })`.
  - `SKY: GroupColour` and `useSky(): BandColours` in `groups/colour.ts`.
  - `inBox(minor: number, currency: string): string`.
- `groupScreenOptions` hides the plain header for `roulette`, `table/new` and `table/[sessionId]`; `wrapped` keeps it. `(app)/_layout.tsx` hides it for
  `join`, `limit`, `pay`, `notifications`, `invite/[token]` and `d/[id]`, **each in the task that moves that screen onto `BandPage`.**

- [ ] **Step 1: Write the failing tests.**

```tsx
test("opened from a link, back goes to the fallback", …)          // expect(app.getPathname()).toBe("/groups")
test("the phone's back button closes a panel, not the page", …)   // BackHandler.mockPressBack(); sheet gone, path unchanged
test("a panel ends at the keyboard", …)                           // support/keyboard.ts, as TellKitty's test does
test("amounts in boxes are written like everywhere else", () => {
  expect(inBox(10000, "ZAR")).toBe("100,00");
  expect(inBox(1000, "JPY")).toBe("1000");
});
```

  In `group-page.test.tsx`, "wrapped" keeps its header, and the three others now have `headerShown: false`.
- [ ] **Step 2: Run** `corepack pnpm test band-page group-page` → FAIL (no such modules).
- [ ] **Step 3: Build them.** `BandPage` and `Sheet` follow `FormPage` and `TellKitty` (safe areas, `useKeyboardCover`, 24 px sheet corners). Leave `FormPage` and
  `TellKitty` as they are. A screen whose header is now hidden must never be without a title and a way back, so its loading, "not found"
  and error states sit inside a `BandPage` too.
- [ ] **Step 4: Run** the two files, then the whole mobile suite → PASS.
- [ ] **Step 5: Commit** `feat(mobile): a coloured top, a panel and a round button to share`.

### Task 4: Who pays?

**Files:**
- Create: `who-pays/fish.ts`, `who-pays/Fish.tsx`, `who-pays/timeline.ts`, `who-pays/Draw.tsx`
- Modify: `app/(app)/groups/[id]/roulette.tsx`
- Test: `test/who-pays.test.ts` (new), `test/roulette.test.tsx`

**Interfaces:**
- Consumes: `BandPage`, the bag, cat and fish layers, `ArtPaths`' `tint`.
- Produces:
  - `FISH_COLOURS = { you, others: [blue, violet, green, pink, teal] }`; `fishColour(index: number, isMe: boolean): string`, where `index` counts the other
    people in the group's order and wraps round.
  - `fishLayout(people: number): { perRow: 2 | 3; small: boolean; scrolls: boolean }`.
  - `drawTimeline(fish: number): { tossAt: number[]; toss: number; shakeAt: number; earsAt: [number, number]; upAt: number; flapAt: number; doneAt: number }`, in ms.
  - `Draw({ fish, winnerId, reduceMotion, onDone }: { fish: FishInfo[]; winnerId: string; reduceMotion: boolean; onDone: () => void })`.

- [ ] **Step 1: Write the failing tests** for the pure parts.

```ts
test.each([2, 6, 13, 40])("%i fish are all in the bag within 1.3 s, and it's over in about 3", (n) => {
  const t = drawTimeline(n);
  expect(t.tossAt).toHaveLength(n);
  expect(Math.max(...t.tossAt) + t.toss).toBeLessThanOrEqual(1300);
  expect(t.shakeAt).toBeGreaterThanOrEqual(Math.max(...t.tossAt) + t.toss);
  expect(t.doneAt).toBeGreaterThan(2500);
  expect(t.doneAt).toBeLessThanOrEqual(3200);
});
test("the sixth other person gets the first colour again", …)
test.each([[6, 2, false, false], [7, 3, true, false], [12, 3, true, false], [13, 3, true, true]])("%i people", (n, perRow, small, scrolls) =>
  expect(fishLayout(n)).toEqual({ perRow, small, scrolls }));
```

- [ ] **Step 2: Add the screen's failing tests** to `roulette.test.tsx`, with fake timers:
  - `nothing is thrown before the ledger answers`: hold the POST; `queryByTestId("draw")` is null and the button is busy; release it and the draw is there.
  - `the cat brings up the winner the ledger picked`: the fish in its mouth names them, and after `doneAt` the words are "Sam pays." and "Everyone in the group can see this."
  - `a tap skips to the end`: press `draw`; "Sam pays." shows at once, and `announceForAccessibility` was called once.
  - `with animations removed the result shows straight away`: no `draw` on screen.
  - `a fish is a checkbox that says the chance`: the checkbox "Sam, 25 percent, in the draw" is checked; pressed, it's "Sam, not in the draw", unchecked.
  - `go again puts the fish back and fetches fresh chances, and doesn't draw`: one more preview GET, still one POST.
  - `leaving mid-draw announces nothing`: unmount, run the timers, no announcement.

  Update the existing tests for the new words ("Draw a name", "Same chance", "By what's owed"). Each still checks the same request body, key, message and lock.
- [ ] **Step 3: Run** `corepack pnpm test who-pays roulette` → FAIL.
- [ ] **Step 4: Build.** Keep everything the screen does today with requests and keys; `highlightSteps` leaves this screen but stays in core for the website.
  `Draw` is one `Animated.Value` clock run linearly to `doneAt` with the native driver, as `Stamp.tsx` does it; everything is an interpolation of it,
  with the ears as `catchHead` risen part-way behind `bagFront`. The scene is hidden from screen readers. Once it's over, the buttons are **Add the bill, paid by Sam** (primary,
  `/expenses/new?payer=…`) and **Go again** (secondary).
- [ ] **Step 5: Run** both files, then the whole suite → PASS.
- [ ] **Step 6: Commit** `feat(mobile): who pays is drawn from a paper bag`.

### Task 5: What the slip says

**Files:**
- Create: `table/name.ts`, `table/tip.ts`, `table/stage.ts`, `table/scan.ts`, `table/keptScan.ts`
- Test: `test/table-logic.test.ts` (new)

**Interfaces:**
- Produces:

```ts
export function mealName(now: Date): string;                                   // "Sunday lunch", in the phone's own time
export type TipChoice = { kind: "percent"; basisPoints: number } | { kind: "amount"; minor: number };
export function tipMinor(choice: TipChoice, itemsTotal: number): number;       // of the items only, rounded down
export function tipOn(s: TableSession): number;                                // the tip charge, 0 without one
export function withTip(charges: TableSession["charges"], minor: number, id: string): ChargeWriteDto[]; // others kept; 0 removes it
export const tipMemory: { get(id: string): TipChoice | null; set(id: string, c: TipChoice): void; forget(id: string): void }; // until the app closes
export function tipBehind(s: TableSession): boolean;                           // the remembered choice isn't what's saved
export function billTotal(s: TableSession): number;                            // items plus every charge
export type Stage = {
  line: string | null;
  button: { label: string; action: "scan" | "type" | "code" | "split"; off: boolean };
  scanAgain: boolean;                                                           // "Scan again" beside the button
  lit: "scan" | "add" | "code" | null;                                         // the round button that's orange too
  editing: boolean;                                                             // tapping a line fixes it (true) or takes it (false)
};
export function hostStage(s: TableSession, now: { uploading: boolean; waitedMs: number; codeShown: boolean }): Stage;
export function scanNote(s: TableSession, uploading: boolean): string | null;  // "Reading the new photo…", on a slip with items
export function scanQuestion(s: TableSession, answeredScanId: string | null): string | null;
export async function loadAnswered(sessionId: string): Promise<string | null>; // keptScan.ts, AsyncStorage
export async function saveAnswered(sessionId: string, scanId: string): Promise<void>;
```

- [ ] **Step 1: Write the failing tests.**

```ts
test.each([["2026-12-13T10:59", "Sunday breakfast"], ["2026-12-13T11:00", "Sunday lunch"], ["2026-12-13T16:00", "Sunday dinner"],
  ["2026-12-13T00:00", "Saturday dinner"], ["2026-12-13T03:59", "Saturday dinner"], ["2026-12-13T04:00", "Sunday breakfast"]])("%s is %s", …)
```

  - Tip: 10% of 70 500 is 7 050; 12.5% of 999 is 124; 10% of ¥1 005 is ¥100. `withTip` keeps a service charge with its id and amount, replaces the old tip,
    and 0 removes only the tip. `tipBehind` is false with nothing remembered, and true when 10% is remembered and the items have grown.
  - Stage, one test per row of the spec's table, and these: a failed photo with no items gives today's message, **Type it in** and `scanAgain`; a failed photo with
    items gives the items' stage; a photo being read with items gives the items' stage and `scanNote` "Reading the new photo…"; a bill reopened with a guest on it
    is past the code (`editing: false`) even though `codeShown` is false; `tipBehind` switches Split off; the label is `Split ${formatMoney(billTotal(s))}`.
  - Question: "Kitty read 6 items (R 705,00). Use them instead?", with "Everyone will have to tap again." added once anyone has tapped, "1 item" in the singular, and null for
    an answered scan, a failed one, or one that filled the bill by itself.
  - `loadAnswered` gives back what was saved, and null for another bill.
- [ ] **Step 2: Run** `corepack pnpm test table-logic` → FAIL.
- [ ] **Step 3: Write them.** A slow photo is one past `SLOW_SCAN_MS`. "5 of 6 items taken" counts lines. Nobody having tapped beats it.
- [ ] **Step 4: Run** → PASS. **Step 5: Commit** `feat(mobile): what a bill's slip says at each step`.

### Task 6: The bill behind the slip

**Files:**
- Create: `table/useHostBill.ts`, `table/link.ts` (`tableLink`, moved from `JoinQr.tsx`)
- Modify: `hooks/useTableSession.ts`
- Test: `test/host-bill.test.tsx` (new; a bare component that uses the hook)

**Interfaces:**
- Consumes: everything from Task 5; `uploadReceipt`, `settle`, `preparePhoto`.
- Produces:
  - `useTableSession(initial, groupId, live = true)`: with `live` false it never connects or fetches.
  - `draftBill(o: { id: string; title: string; currency: string; payer: { id: string; displayName: string }; meId: string }): TableSession`, at version 0.
  - `useHostBill(initial: TableSession, groupId: string): HostBill`. A bill at version 0 hasn't been created.

```ts
export type ItemWrite = { id: string; description: string; quantity: number; lineTotalMinor: number };
export type HostBill = {
  session: TableSession; created: boolean; busy: boolean; uploading: boolean; waitedMs: number;
  error: string | null; setError: (e: string | null) => void;
  change: (d: Partial<Pick<TableSession, "title" | "currency">> & { payerMemberId?: string }) => void; // only before it's created
  scan: (from: "camera" | "library") => Promise<void>;
  saveItems: (items: ItemWrite[]) => Promise<boolean>;
  tip: TipChoice | null; setTip: (c: TipChoice) => Promise<boolean>; retryTip: () => Promise<boolean>;
  question: string | null; takeScan: () => Promise<void>; keepMine: () => void;
  claim: (itemId: string, on: boolean) => Promise<boolean>;
  lock: () => Promise<boolean>; unlock: () => Promise<boolean>; cancel: () => Promise<boolean>; confirm: () => Promise<boolean>;
  matchGuest: (guestId: string, name: string, memberId: string | null) => Promise<void>; // null adds them to the group
  leave: () => void; // the screen is going away
};
```

- [ ] **Step 1: Write the failing tests.**
  - `nothing is created until there's a photo or an item`: opening, renaming, changing the payer, and a cancelled camera send no POST.
  - `the first item creates the bill, then saves the item`: POST `/table-sessions` with the draft's id, title, currency and payer, then PUT `/items`, in that order.
  - `a create whose reply was lost isn't made twice`: the first POST throws; saving again GETs the bill, finds it, and goes straight to PUT `/items`; one POST in all.
  - `a create that really failed is tried again, with the new name`: the GET is a 404, so a second POST goes out with the same id.
  - `a tip percentage follows the items`: 10% on 15 000, then items of 20 000: the next charges PUT has a tip of 2 000. `an amount stays put`: no charges PUT.
  - `setting a tip keeps the service charge`: the body has the service charge untouched, plus the tip.
  - `a tip that didn't save leaves it behind`: the second PUT fails, `tipBehind` is true, `retryTip` clears it.
  - `a second photo with its own tip wins; without one the old tip is put back`: both cases, and a bill reopened with a R 50,00 tip and no memory keeps R 50,00.
  - `Use them asks once, even if the bill still carries the suggestion`, and `Keep mine is remembered after reopening`.
  - `a paw that didn't save comes off, with the error`.
  - The guest tests that are in `table-host.test.tsx` now (one key per guest, double tap, replay).
- [ ] **Step 2: Run** `corepack pnpm test host-bill` → FAIL.
- [ ] **Step 3: Build it.** Move the logic out of `HostTable.tsx` and `ReceiptScan.tsx` rather than rewriting it.
  - Creating: one private `ensureCreated()` that every photo and item save awaits. After a create with no answer (a throw or a 5xx), the next try GETs the bill first.
  - After any change to the items, and after `takeScan`, send the charges if `tipBehind`. When `takeScan`'s photo has no tip, remember the tip that was on the bill before asking.
    When the last item goes, forget the tip.
  - `claim` shows the paw at once (a local overlay on `session.items`), then settles on what the server says.
- [ ] **Step 4: Run** the file → PASS, then `table-claim` (the hook is shared) → PASS. **Step 5: Commit** `feat(mobile): a bill that's only created once there's something on it`.

### Task 7: The slip, from empty to full

**Files:**
- Create: `components/table/Slip.tsx`, `ItemSheet.tsx`, `OptionsSheet.tsx`, `TipRow.tsx`
- Modify: `components/table/HostTable.tsx`, `app/(app)/groups/[id]/table/new.tsx`, `app/(app)/groups/[id]/table/[sessionId].tsx`, `app/(app)/groups/[id]/expenses/new.tsx`, `components/Icon.tsx`
- Delete: `components/table/ReceiptScan.tsx`
- Test: `test/table-host.test.tsx`, `test/receipt-scan.test.tsx`, `test/table-claim.test.tsx`

**Interfaces:**
- Consumes: `useHostBill`, `hostStage`, `BandPage`, `Sheet`, `RoundButton`.
- Produces:
  - `HostTable({ initial, groupId }: { initial: TableSession; groupId: string })`, used with a draft by `new.tsx` and with a real bill by `[sessionId].tsx`.
  - `Slip({ session, meId, onLine, edits, appear, children })`: `onLine?: (item) => void`; `edits` makes a line say "Fix Burger" instead of taking it; `appear` drops
    the lines in one by one, all within a second; `children` go under the total.
  - `expenses/new` also reads `title` and `currency` (an unknown currency is ignored).

- [ ] **Step 1: Write the failing tests.**
  - `the empty slip needs nothing filled in`: at 13:00 on a Sunday, "Sunday lunch", "You're paying" and the orange "Scan the slip" are there, and so are the privacy note and "Show code" (off).
  - `Split it evenly opens a normal expense with the name and payer`: the form has "Sunday lunch" and Sam as payer, and nothing was POSTed.
  - `offline, only Split it evenly works`: "Needs a connection" shows and the rest is disabled.
  - `the name, payer and currency are fixed once the bill exists`: the pen and the arrow are gone.
  - `a photo fills the slip`: reading line, then six lines, then "Looks right, show the code".
  - `after 20 seconds the button offers typing`, and `a photo that can't be read says why and offers Type it in and Scan again`.
  - `a failed photo doesn't matter once there are items`.
  - `tapping a line fixes it and keeps who took it`: the PUT has every item, with the same ids.
  - `Add another saves and clears the panel`, and `a failed save keeps what was typed`.
  - `Remove takes the line off`, and `an item needs a name, 1 to 99 and a price` (today's message).
  - `the tip row`: None, 10%, 12%, 15% and Other; a saved tip nobody remembers shows as Other with its amount; a service charge has its own line, and the total has everything.
  - `The tip didn't update`: the message with Try again, and Split off.
  - `a second photo asks on the slip and never blocks the orange button`.

  The existing photo, tip and item tests move to the new words and keep their request checks. `starting a table creates it and opens it` becomes `the first item creates the table`.
- [ ] **Step 2: Run** `corepack pnpm test table-host receipt-scan table-claim` → FAIL.
- [ ] **Step 3: Build.** Follow the first phone of `5-one-slip-that-leads.html`. `Show code` is off until there are items (Claude's call: the code would open on nothing). The slip's
  torn edge is an SVG path in the app. `new.tsx` keeps its route and never navigates when the bill is created, so a photo in flight and an open panel survive. The payer and currency
  panel reuses `Chips` and `CurrencyPicker`. Charges read "Service", "Delivery" and "Other".
- [ ] **Step 4: Run** the three files, then the whole suite → PASS. **Step 5: Commit** `feat(mobile): a bill starts with the camera, not a form`.

### Task 8: The code, the split, and the end

**Files:**
- Create: `components/table/CodeSheet.tsx`, `SplitSheet.tsx`, `BowlDone.tsx`
- Modify: `components/table/HostTable.tsx`
- Delete: `components/table/JoinQr.tsx`
- Test: `test/table-host.test.tsx`

**Interfaces:**
- Consumes: `art.bowl`, `tableLink`, `HostBill`.
- Produces: `BowlDone({ title, children, action, onAction }: { title: string; children: string; action: string; onAction: () => void })`, also used in Task 9.

- [ ] **Step 1: Write the failing tests.**
  - `the code names who's in`: "Waiting for your friends…", then "Thabo, Sam and Lerato are in" after a change event; the QR holds `tableLink`; Share sends the link.
  - `after the code is shown a tap takes the line`, with the paw there before the server answers, and `Fix an item opens the panel until Done`.
  - `Split locks the bill, then shows the server's amounts`: POST `/lock`, then "Here is the split" with the amounts in that reply.
  - `a second tap where Split was doesn't confirm`: press Split, then Confirm straight away: no POST `/confirm`. 600 ms later, pressing it sends one.
  - `closing the split unlocks it`; `if unlocking fails the panel stays, with the error`; `if locking fails there's no panel`.
  - `a locked bill opens on the split`.
  - `Confirm waits until every guest who took something is matched`; "Who is Thabo in the group?" is under Thabo's name.
  - `what nobody took is explained`, and only when something wasn't taken.
  - `confirming ends on the cat and its bowl`: "Split!", and "Everyone can see what they owe Sam." when Sam pays. `Back to the group` goes to the group.
  - `cancelling asks first`: pressing the link sends nothing; accepting sends POST `/cancel` and goes to the group.
  - `leaving an empty bill cancels it`, for Back and for Split it evenly; `not while a photo is being read`; `not when it has items`.
  - `leaving while a photo uploads, which then fails, cancels it`.
  - `a bill confirmed or cancelled somewhere else`: the right words, "Back to the group", and no Split or Scan button.
- [ ] **Step 2: Run** `corepack pnpm test table-host` → FAIL.
- [ ] **Step 3: Build.** The split panel is up exactly while `session.status === "locked"`: no flag of its own. Confirm ignores taps for 600 ms after the panel appears. Leaving is one
  `beforeRemove` listener that calls `bill.leave()`; `leave` cancels a created bill with no items, unless a photo is uploading or being read, and an upload that fails after that
  cancels it then. The QR code stays dark on white in dark mode.
- [ ] **Step 4: Run** the file, then the whole suite → PASS. **Step 5: Commit** `feat(mobile): one button from the code to the split`.

### Task 9: A friend at the table

**Files:**
- Modify: `components/table/ClaimTable.tsx`
- Delete: `components/table/ItemList.tsx`
- Test: `test/table-claim.test.tsx`

**Interfaces:** Consumes `Slip`, `BowlDone`, `BandPage`, `myShare`.

- [ ] **Step 1: Write the failing tests.**
  - `while it's open`: "Sam is paying. Tap everything you had.", "Your share so far", and "R 68,20 hasn't been taken yet" or "Everything has been taken".
  - `the paw lands when you tap and comes off if it didn't save`.
  - `while the host looks at the split`: "The host is checking the split. Hang on.", taps off, "Your share if this is confirmed" with the server's amount, and "Includes your part of what
    nobody took." only when something wasn't taken. Back to "so far" when it opens again.
  - `confirmed`: "Your share is R 319,74" and "Pay Sam. It's already in the group, so nobody has to remember it."; `See it in the group` goes to the group. Today's words for the payer, for
    nothing owed, and for an unknown final amount.
  - Today's words for cancelled and closed, and "No items yet. The host is adding them."
- [ ] **Step 2: Run** `corepack pnpm test table-claim` → FAIL. **Step 3: Build** (first phone of `4-the-bill-at-the-table.html`). The sums stay `myShare`'s.
- [ ] **Step 4: Run** the file, then the whole suite → PASS. **Step 5: Commit** `feat(mobile): the bill for everyone else at the table`.

### Task 10: Signed out

**Files:** Modify `app/sign-in.tsx`; create `mascot/IconCat.tsx`. Test: `test/sign-in.test.tsx` (new).

**Interfaces:** Consumes `art.iconBack`, `art.iconPaws`. Produces `IconCat({ width }: { width: number })`: back, coin with its "R", paws.

- [ ] **Step 1: Write the failing test** `signed out shows the cat, the promise and one button`: "Unlimited expenses, no ads, free forever." in full, and a notice and an error both above the button.
- [ ] **Step 2: Run** → FAIL. **Step 3: Build.** **Step 4: Run** → PASS. **Step 5: Commit** `feat(mobile): the signed-out screen's new look`.

### Task 11: Invites

**Files:** Create `invites/Envelope.tsx`. Modify `app/(app)/join.tsx`, `app/(app)/invite/[token].tsx`, `app/(app)/_layout.tsx`. Test: `test/join.test.tsx`.

**Interfaces:** Produces `Envelope({ letter }: { letter?: ReactNode })`: closed without a letter; the letter slides out once, and is simply out with animations removed.

- [ ] **Step 1: Write the failing tests** (mock `expo-clipboard`).
  - `Paste the link opens the invite`, and `the clipboard is only read when it's pressed`.
  - `the wrong thing copied`: "That doesn't look like a Kitty invite link.", with an empty box to type in. `nothing copied` does the same.
  - `Type it in instead opens the box`, and the existing typed-link tests through it.
  - `an invite shows the group's name on the letter`, two lines at most, with the placeholder line when there is one, and Join group at the bottom.
  - `an expired invite shows the closed envelope and today's message`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Build.** **Step 4: Run** → PASS. **Step 5: Commit** `feat(mobile): invites come in an envelope`.

### Task 12: Me, notifications and the owing limit

**Files:**
- Create: `notifications/summary.ts`, `home/CoinDisc.tsx`, `home/limitSteps.ts`, `personal/payday.ts`
- Modify: `app/(app)/(tabs)/account.tsx`, `app/(app)/(tabs)/_layout.tsx` (Me draws its own top), `app/(app)/notifications.tsx`, `app/(app)/limit.tsx`, `app/(app)/_layout.tsx`, `home/Coin.tsx`, `home/faces.ts`, `packages/core/src/notifications.ts`
- Test: `test/account.test.tsx`, `test/notifications.test.tsx`, `test/home-limit.test.tsx`, `test/home-coin.test.tsx`, `packages/core/test/notifications.test.ts`

**Interfaces:**
- Consumes: `usePersonal`, `useOwingLimit`, `coinTotals`, `art.collarCat`, `art.bell`, `inBox`.
- Produces:

```ts
export function newsSummary(s: NotificationSettingsDto): "Phone and email" | "Phone only" | "Email only" | "Some on" | "Off";
export function limitStep(minor: number, currency: string): number;          // R 100 from R 1 000, R 10 from R 100, else R 1, in any currency
export function stepped(minor: number, by: 1 | -1, currency: string): number; // never below one step
export function owingFace(t: CoinTotals, limit: Amount | null, personal: PersonalTotals | null, countBills: boolean): { amount: string; line: string | null; over: boolean; fraction: number };
export function ordinal(day: number): string;                                // payday.ts: "25th", "1st", "11th"
export function CoinDisc(p: { size: number; fraction: number; ring: string; children: ReactNode }): ReactNode;
```

- [ ] **Step 1: Write the failing tests.**
  - Summary: each of the five, and with email unavailable the stored email switches count as off (Claude's call: no email is going out).
  - Me: `a value that hasn't loaded is blank`, never "Off" or "Not set", for each of the three; "On the 25th", and `ordinal` for 1, 2, 3, 11, 12, 13, 21, 22, 23 and 31; `signing out works even when your details couldn't load` still passes.
  - Notifications: one table with a Phone and an Email switch per row; `the bell rings once a switch-on has saved`, not for a switch-off, a failed save, or with animations removed; the label
    "What you owe, every Monday" in core.
  - Steps: from R 1 000, − gives R 900; from R 900, + gives R 910; from R 1, − stays; ¥1 000 moves by ¥100.
  - Limit: "41% of your limit" for 41.9%, "99% of your limit" just under it, "R 50,00 over your limit" with a full ring, and a first limit with the box open, an empty ring, and no − or + until there's an amount.
    `the ring follows − and + before anything is saved`, and `nothing is saved until Save`.
  - Existing Home coin tests pass unchanged.
- [ ] **Step 2: Run** the four mobile files and core → FAIL. **Step 3: Build.** `owingFace` uses the same counting as `oweFace`, so Home and this screen can't disagree. Me loads `/me/notifications`
  and `usePersonal`, and a failed load there only leaves its value blank.
- [ ] **Step 4: Run** the mobile suite, core's and the web's → PASS. **Step 5: Commit** in two: `feat(mobile): the Me tab, notifications and owing limit` and `feat(core): plainer words for the Monday message`.

### Task 13: Your pay, and the Personal fixes

**Files:** Modify `app/(app)/pay.tsx`, `app/(app)/_layout.tsx`, `personal/BillForm.tsx`, `personal/BillRow.tsx`, `app/(app)/bills/paid.tsx`, `app/(app)/(tabs)/personal.tsx`, `personal/payday.ts`. Test: `test/personal.test.tsx`.

**Interfaces:** Consumes `ordinal` and `inBox`. Produces `paydayLine(day: number): string` in `personal/payday.ts`.

- [ ] **Step 1: Write the failing tests.** "Paid on the 25th of every month.", "Paid on the 31st, or the last day in shorter months." (29 and 30 too). `tapping a day in the grid
  sets payday`, with the PUT body as today. `pay and bills open written with a comma`: "6000,00". `a paid bill has a tick in its circle`. `pay in another currency says Not counted`. Offline still can't save.
- [ ] **Step 2: Run** → FAIL. **Step 3: Build.** `bills/paid.tsx` opens its amount with `inBox` too: the same box on the same tab. **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** in two: `feat(mobile): pick payday from a grid` and `fix(mobile): small fixes on the Personal tab`.

### Task 14: A link from an AI assistant

**Files:** Modify `app/(app)/d/[id].tsx`, `app/(app)/_layout.tsx`. Test: `test/draft-link.test.tsx`.

- [ ] **Step 1: Change the test** to the new line, "Your AI assistant filled this in. Nothing is saved until you tap Save.", on the band. **Step 2: Run** → FAIL. **Step 3: Build**; the card is untouched. **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(mobile): the assistant's draft, in the new look`.

### Task 15: On the phone

- [ ] **Step 1: Run every suite and typecheck:** mobile, core, money, api-client, web. Expected: all pass.
- [ ] **Step 2: Build and start the emulator** against the local stack (this folder's path is long: install with `--virtual-store-dir C:/Users/zakhi/.kvs`).
- [ ] **Step 3: Compare every screen** with its mockup, in light and dark. Fix what differs, each with a test where one can catch it.
- [ ] **Step 4: Split a whole bill,** a guest joining from a browser. **Count the taps: 9 or fewer, no typing,** with one line taken by the host, one guest to match and a 10% tip. If it's more, cut taps before going on.
- [ ] **Step 5: Watch the draw** with 2, 6 and 13 people, animations on and removed.
- [ ] **Step 6: Largest text size:** no figure cut off. Links to a bill, an invite and a draft still open.
- [ ] **Step 7: Review the whole branch,** fix what matters, and ask the owner to try it. Then ask before pushing or opening the PR.

## Calls made in this plan

- **"Show code" is off until there's an item,** because friends would join an empty bill.
- **Confirm ignores taps for the first 0.6 seconds,** so a double tap on Split can't save it unread.
- **After a second photo without a tip, any tip that was on the bill is put back,** even one the app no longer remembers setting.
- **With an unverified email address, Me counts the email switches as off.**
- **The "what did it come to" box on Personal** gets the comma too.
- **A duplicated, unused block in the cat's drawing script** (from part (a)) is removed.
