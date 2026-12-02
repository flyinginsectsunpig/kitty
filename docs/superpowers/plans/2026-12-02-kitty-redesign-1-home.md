# Kitty redesign, piece 1: home screen implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the Android app a tab bar (Home, Groups, Me), a Home screen built around a flippable owe/owed coin with
the cat mascot, a finished first-sign-in state, Plus Jakarta Sans everywhere, and a real app icon.

**Architecture:**
- **Pure helpers, tested first:** totals, coin faces, limit storage, invite parsing and greeting live in small modules
  under `src/home` and `src/lib`.
- **Thin screens on top:** the screens use those helpers.
- **Mascot art:** exported once from the locked Blender scripts into a generated TypeScript file, drawn with
  `react-native-svg` and animated with React Native's `Animated`.
- **Navigation:** an expo-router `(tabs)` group holds the three tabs. Every other screen stays in the existing
  `(app)` stack.

**Tech Stack:** Expo 58, React Native 0.88, expo-router, react-native-svg, expo-font (new), Jest with jest-expo and
expo-router/testing-library, Blender 5.2 (art export only).

**Spec:** `docs/superpowers/specs/2026-12-02-kitty-redesign-1-home-design.md`

## Global Constraints

- **Scope:** Android app only, `apps/mobile`. No server, API or web changes.
- **Dependencies:** one new one, `expo-font`. Any other new package needs the owner's OK first.
- **Downloads:** download font files only after asking the owner. Name the file, its source and its size.
- **Font:** Plus Jakarta Sans, Regular 400, SemiBold 600 and Bold 700, embedded at build time through the expo-font
  config plugin.
- **Colours:**
  - page stone-50 with white cards (`theme.ts` light and dark);
  - accent `#ea580c`;
  - cat: body `#f97316`, outline `#c2410c`, inner ear `#fdba74`, eyes `#1c1917`, nose `#e8798a`;
  - icon background `#ffedd5`.
- **Anti-goals:**
  - the coin always opens showing a number;
  - nothing loops next to a balance (the sleeping cat is still);
  - with reduce motion on, the cat never moves;
  - no "coming soon" anywhere;
  - no converted figures.
- **Copy, exact:**
  - "You owe", "You're owed", "All square", "across N groups", "of your R1,000 limit" (formatted), "Set a limit",
    "R120 over your limit" (formatted);
  - "Tell Kitty", "Add an expense or ask a question in plain words, like ‘petrol R600 with Sam’ or ‘how much do I owe?’";
  - "Start your first group", "For your flat, a trip or a dinner. Kitty keeps track of who owes what.";
  - "Start a group", "Join with an invite link", "That doesn't look like a Kitty invite link.";
  - "Once you're in a group, you can tell Kitty about expenses in plain words.";
  - "Owing limit", "Off", "Save", "Turn off", "See all".
- **Conventions:**
  - tests run red, then green;
  - one commit per task, conventional commit messages, no Claude credit;
  - run from `apps/mobile`: `pnpm test`, `pnpm typecheck`.

## Review Focus

1. **Offline with a cached groups list:** Home renders the coin and groups from the cache, with the offline note
   (test in Task 8).
2. **Another account on the same phone:** it doesn't see the previous user's owing limit (test in Task 3).
3. **A limit saved in ZAR when the main currency is now EUR:** it shows "Off" and draws no ring, never a ZAR-vs-EUR
   ratio (test in Task 4).
4. **Pasted invite links with a trailing slash, a query string, surrounding spaces, or the wrong host:** the first
   three work; the wrong host is rejected (test in Task 5).
5. **A push or deep link straight to `/groups/<id>`:** it still opens the group, with the tab bar hidden there (test
   in Task 7).

---

### Task 1: Plus Jakarta Sans as the app's font

**Files:**
- Modify: `apps/mobile/package.json` (add `expo-font`, using the version `npx expo install expo-font` picks for SDK 58)
- Create: `apps/mobile/assets/fonts/PlusJakartaSans-Regular.ttf`, `-SemiBold.ttf`, `-Bold.ttf`, and `OFL.txt`
- Modify: `apps/mobile/app.config.ts` (plugin)
- Modify: `apps/mobile/src/theme.ts`
- Test: `apps/mobile/test/theme.test.tsx`, `apps/mobile/test/app-config.test.ts`

**Interfaces:**
- Produces: `export const fonts = { regular: "PlusJakartaSans-Regular", semibold: "PlusJakartaSans-SemiBold", bold: "PlusJakartaSans-Bold" } as const`
  and `export function fontFamily(weight?: TextStyle["fontWeight"]): string` in `src/theme.ts`.
- `makeStyles` adds `fontFamily: fontFamily(style.fontWeight)` to every style that has `fontSize` and no
  `fontFamily`.

- [ ] **Step 1: Ask the owner before downloading.** Get the three TTFs and OFL.txt from the official Plus Jakarta Sans
  release (github.com/tokotype/PlusJakartaSans), stating each file's size. Save them under `assets/fonts/`.
- [ ] **Step 2: Write failing tests**

```ts
// theme.test.tsx
test.each([[undefined, "PlusJakartaSans-Regular"], ["400", "PlusJakartaSans-Regular"], ["normal", "PlusJakartaSans-Regular"],
  ["500", "PlusJakartaSans-SemiBold"], ["600", "PlusJakartaSans-SemiBold"], ["700", "PlusJakartaSans-Bold"], ["bold", "PlusJakartaSans-Bold"], ["800", "PlusJakartaSans-Bold"]] as const)
  ("weight %s uses %s", (w, family) => expect(fontFamily(w)).toBe(family));

test("makeStyles gives text styles the font for their weight and leaves others alone", () => {
  const useS = makeStyles(() => ({ title: { fontSize: 22, fontWeight: "700" }, box: { padding: 4 }, own: { fontSize: 12, fontFamily: "monospace" } }));
  let s: any; function P() { s = useS(); return null; } render(<P />);
  expect(s.title.fontFamily).toBe("PlusJakartaSans-Bold");
  expect(s.box.fontFamily).toBeUndefined();
  expect(s.own.fontFamily).toBe("monospace");
});

// app-config.test.ts
test("the fonts are embedded at build time", () => {
  const plugin = config.plugins?.find((p) => Array.isArray(p) && p[0] === "expo-font");
  expect(plugin).toEqual(["expo-font", { fonts: ["./assets/fonts/PlusJakartaSans-Regular.ttf", "./assets/fonts/PlusJakartaSans-SemiBold.ttf", "./assets/fonts/PlusJakartaSans-Bold.ttf"] }]);
});
```

- [ ] **Step 3: Run them and see them fail.** Run `pnpm test -- theme app-config`. Expected: FAIL, because `fontFamily`
  isn't exported and the plugin is missing.
- [ ] **Step 4: Implement.** Add the `expo-font` plugin to `app.config.ts` with that exact list. Add `fonts`,
  `fontFamily` and the `makeStyles` mapping in `theme.ts`.
- [ ] **Step 5: Run tests and typecheck.** Run `pnpm test` and `pnpm typecheck`. Expected: all pass.
- [ ] **Step 6: Commit.** Message: `feat(mobile): Plus Jakarta Sans as the app's font`

### Task 2: Coin totals and main currency

**Files:**
- Create: `apps/mobile/src/home/totals.ts`
- Test: `apps/mobile/test/home-totals.test.ts`

**Interfaces:**
- Consumes: `GroupSummaryDto` from `@kitty/api-client`.
- Produces:
  - `type Amount = { currency: string; minor: number }`;
  - `type CoinTotals = { main: string; owe: number; owed: number; oweExtras: Amount[]; owedExtras: Amount[]; owedGroups: number; groupCount: number }`;
  - `coinTotals(groups: readonly GroupSummaryDto[]): CoinTotals`.
- `owe` and `owed` are positive minor units in `main`. The extras list the other currencies, sorted by currency code,
  and leave out zeros.

- [ ] **Step 1: Write failing tests** (`g(base, ...nets)` is a local helper that builds a summary):

```ts
test("sums negatives into owe and positives into owed, per currency", () => {
  const t = coinTotals([g("ZAR", ["ZAR", -36700]), g("ZAR", ["ZAR", 52000]), g("ZAR", ["ZAR", -1000], ["EUR", -2000])]);
  expect(t).toMatchObject({ main: "ZAR", owe: 37700, owed: 52000, oweExtras: [{ currency: "EUR", minor: 2000 }], owedExtras: [], owedGroups: 1, groupCount: 3 });
});
test("main currency is the base most groups use; a tie goes to the first", () => {
  expect(coinTotals([g("EUR"), g("ZAR"), g("ZAR")]).main).toBe("ZAR");
  expect(coinTotals([g("USD"), g("ZAR")]).main).toBe("USD");
});
test("no groups: ZAR, nothing owed", () => expect(coinTotals([])).toMatchObject({ main: "ZAR", owe: 0, owed: 0, groupCount: 0 }));
```

- [ ] **Step 2: Run it and see it fail.** Run `pnpm test -- home-totals`. Expected: FAIL, because the module is
  missing.
- [ ] **Step 3: Implement `coinTotals`.**
- [ ] **Step 4: Run it and see it pass.** Run `pnpm test -- home-totals`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(mobile): totals for the home coin`

### Task 3: The owing limit, stored per user

**Files:**
- Create: `apps/mobile/src/home/limit.ts`
- Test: `apps/mobile/test/home-limit.test.tsx`

**Interfaces:**
- Consumes: `Amount` (Task 2), `useOffline().userKey`, AsyncStorage.
- Produces:
  - `loadLimit(userKey: string): Promise<Amount | null>`;
  - `saveLimit(userKey: string, limit: Amount): Promise<void>`;
  - `clearLimit(userKey: string): Promise<void>`;
  - the hook `useOwingLimit(): { limit: Amount | null; loaded: boolean; save(limit: Amount): Promise<void>; clear(): Promise<void> }`.
- The storage key is `kitty.owingLimit.${userKey}`. A corrupt value reads as `null`.

- [ ] **Step 1: Write failing tests.**
  - `save then load returns the same limit`;
  - `another user key sees no limit` (Review Focus 2);
  - `clear removes it`;
  - `a corrupt stored value reads as null`.
- [ ] **Step 2: Run them and see them fail.** Run `pnpm test -- home-limit`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and see them pass.** Run `pnpm test -- home-limit`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(mobile): owing limit kept on the phone per user`

### Task 4: Coin faces (what each side says)

**Files:**
- Create: `apps/mobile/src/home/faces.ts`
- Test: `apps/mobile/test/home-faces.test.ts`

**Interfaces:**
- Consumes: `CoinTotals` and `Amount` (Task 2), `formatMoney` from `@kitty/money`.
- Produces:
  - `type Face = { label: "You owe" | "You're owed" | "All square"; amount: string; line: string | null; lineTone: "muted" | "owes"; setLimit: boolean; ring: { tone: "owes" | "owed"; fraction: number } | null }`;
  - `coinFaces(t: CoinTotals, limit: Amount | null): { front: Face; back: Face | null }`.

- [ ] **Step 1: Write failing tests.** `fmt` is `formatMoney`, so each test matches what the app prints.
  - Owe front, with a limit and an extra currency:
    - `line` is `` `and ${fmt(2000,"EUR")} · of your ${fmt(100000,"ZAR")} limit` ``;
    - `ring` is `{ tone: "owes", fraction: 0.367 }`.
  - No limit: `setLimit: true`, `ring: null`, and the line holds only the extras (or `null`).
  - Over the limit: `line` is `` `${fmt(12000,"ZAR")} over your limit` ``, `lineTone: "owes"`, and `fraction: 1`.
  - Limit in another currency (Review Focus 3): treated as no limit, so `setLimit: true` and `ring: null`.
  - Owe 0 and owed above 0: the front is "You're owed", its line is "across 2 groups", and `back` is the owe face.
  - Owed face: `ring: { tone: "owed", fraction: 1 }` when owed > 0, otherwise `null`.
  - All square: the front is "All square" with `fmt(0, main)`, and `back` is `null`.
- [ ] **Step 2: Run them and see them fail.** Run `pnpm test -- home-faces`. Expected: FAIL.
- [ ] **Step 3: Implement `coinFaces`.**
  - Join the extras and the limit with `" · "`.
  - On the owed face, put the extras first, then "across N groups" ("group" when N is 1).
- [ ] **Step 4: Run them and see them pass.** Run `pnpm test -- home-faces`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(mobile): what each side of the coin says`

### Task 5: Invite links and the greeting

**Files:**
- Create: `apps/mobile/src/lib/invite-link.ts`, `apps/mobile/src/home/greeting.ts`
- Test: `apps/mobile/test/invite-link.test.ts`, `apps/mobile/test/home-greeting.test.ts`

**Interfaces:**
- Produces:
  - `inviteToken(input: string, webUrl = config.webUrl): string | null`. It accepts `kitty://invite/<token>` and
    `<webUrl origin>/invite/<token>`. The token matches `[A-Za-z0-9_-]+`. It trims whitespace and ignores a trailing
    slash, a query string or a hash.
  - `greeting(now: Date, displayName: string): string`. It returns "Good morning, X" from 05:00, "Good afternoon, X"
    from 12:00, and "Good evening, X" from 18:00 until 04:59. X is the first word of `displayName`.
- [ ] **Step 1: Write failing tests.**
  - Invite: the https and kitty forms, `"  https://kitty.example/invite/abc_1/?x=1#y "` → `"abc_1"`,
    `https://evil.example/invite/abc` → `null`, `"hello"` → `null`, and `https://kitty.example/groups/abc` → `null`.
    Use `webUrl = "https://kitty.example"`.
  - Greeting: 04:59 gives evening, 05:00 morning, 12:00 afternoon, 18:00 evening; "Sam Smith" → "Sam".
- [ ] **Step 2: Run them and see them fail.** Run `pnpm test -- invite-link home-greeting`. Expected: FAIL.
- [ ] **Step 3: Implement both.**
- [ ] **Step 4: Run them and see them pass.** Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(mobile): invite link parsing and the home greeting`

### Task 6: Mascot art exported from Blender

**Files:**
- Create: `docs/design/mascot/export_svg.py`
- Create (generated, committed): `apps/mobile/src/mascot/art.generated.ts`
- Create: `apps/mobile/src/mascot/CatArt.tsx`
- Test: `apps/mobile/test/mascot.test.tsx`

**Interfaces:**
- Produces:
  - `type ArtPath = { d: string; fill?: string; stroke?: string; width?: number }`;
  - `type ArtLayer = { viewBox: string; paths: ArtPath[] }`;
  - `export const art: { peekHead: ArtLayer; peekPaws: ArtLayer; asleep: ArtLayer }` (the peek layers share one
    viewBox, so they line up);
  - `<CatArt layer="peekHead" | "peekPaws" | "asleep" width={number} />`, drawn with `react-native-svg`
    (`accessible={false}`; the coin carries the label).
- Export rules, as the spec says:
  - Build the pose with `kitty_poses.py`'s functions, without rendering.
  - For each curve object, ordered by world z:
    - read each spline's evaluated Bézier points and handles;
    - apply the world matrix;
    - flip y;
    - write a cubic path.
  - Filled 2D curves → `fill`. Bevelled curves → `stroke` with `width = 2 × bevel_depth × world scale`, round caps.
  - Skip objects named `coin*`, `rim*` and text objects.
  - The peek head goes to `peekHead`; the mitten groups go to `peekPaws`.

- [ ] **Step 1: Write a failing test.**
  - Each layer has a viewBox and at least 5 paths.
  - Every `d` starts with `M` and contains only `M`, `C`, `Z`, digits, spaces, `.`, `,` and `-`.
  - `peekHead.viewBox === peekPaws.viewBox`.
  - `<CatArt layer="asleep" width={200} />` renders without crashing.
- [ ] **Step 2: Run it and see it fail.** Run `pnpm test -- mascot`. Expected: FAIL.
- [ ] **Step 3: Write `export_svg.py` and run it.** Command:
  `blender --background --python docs/design/mascot/export_svg.py`. It writes `art.generated.ts`.
- [ ] **Step 4: Check the export against the renders.** Render each layer in a scratch SVG viewer and compare it with
  `cat_peek.png` and `cat_asleep.png`. Shapes, colours and outlines must match.
- [ ] **Step 5: Implement `CatArt`, then run the tests.** Run `pnpm test -- mascot`. Expected: PASS.
- [ ] **Step 6: Commit.** Message: `feat(mobile): the cat mascot, exported from its Blender source`

### Task 7: Tabs (Home, Groups, Me)

**Files:**
- Create:
  - `apps/mobile/src/app/(app)/(tabs)/_layout.tsx` (expo-router `Tabs`; icons drawn with react-native-svg in
    `src/components/TabIcon.tsx`);
  - `(tabs)/home.tsx` (a placeholder that only renders the greeting, until Task 8).
- Move:
  - `(app)/groups/index.tsx` → `(app)/(tabs)/groups.tsx`;
  - `(app)/account.tsx` → `(app)/(tabs)/account.tsx`.
- Modify:
  - `src/app/index.tsx` (redirect `/home`);
  - `src/app/sign-in.tsx` (`safeNext(next, "/home")`);
  - `src/app/(app)/_layout.tsx` (`next === "/home"`).
- Test:
  - `apps/mobile/test/tabs.test.tsx`;
  - update the route keys in `groups.test.tsx`, `account.test.tsx`, `auth/sign-in.test.tsx`, `dark-mode.test.tsx`,
    `notifications.test.tsx`, `offline-cache-screens.test.tsx` and `ask.test.tsx`.

**Interfaces:**
- Produces: routes `/home`, `/groups` and `/account` inside tabs labelled "Home", "Groups" and "Me".
- The groups list no longer has the "Account" header link (the Me tab replaces it).

- [ ] **Step 1: Write failing tests.**
  - `/home` shows tabs named Home, Groups and Me.
  - Pressing Groups shows the list; pressing Me shows "Sign out".
  - `/groups/g1` renders the group screen, with no tab named "Home" visible (Review Focus 5).
  - `/` lands on `/home`.
  - Sign-in with no `next` replaces to `/home`.
- [ ] **Step 2: Run them and see them fail.** Run `pnpm test -- tabs`. Expected: FAIL.
- [ ] **Step 3: Implement the tab layout and the moves.** Update the existing tests' route keys and remove the old
  "Account button" test, which the Me tab replaces.
- [ ] **Step 4: Run the full suite and typecheck.** Run `pnpm test` and `pnpm typecheck`. Expected: all pass.
- [ ] **Step 5: Commit.** Message: `feat(mobile): Home, Groups and Me tabs`

### Task 8: Home screen with the coin

**Files:**
- Create:
  - `apps/mobile/src/home/Coin.tsx`;
  - `src/home/TellKitty.tsx`;
  - `src/home/TopGroups.tsx`;
  - `src/home/Welcome.tsx` (the no-groups state);
  - `src/components/GroupRow.tsx` (moved out of the groups tab, reused by both).
- Create: `apps/mobile/src/app/(app)/join.tsx` (paste an invite link).
- Modify: `(tabs)/home.tsx` and `(tabs)/groups.tsx` (use `GroupRow`; remove `PlainEntry` and `WaitingToSync`; move the
  "New group" button into the header).
- Test: `apps/mobile/test/home.test.tsx`, `apps/mobile/test/join.test.tsx`, and update `groups.test.tsx`.

**Interfaces:**
- Consumes: `coinTotals`, `coinFaces`, `useOwingLimit`, `greeting`, `inviteToken`, `CatArt`.
- `Coin` props: `{ totals: CoinTotals; limit: Amount | null; onSetLimit(): void }`.
- The coin is a `button`. Its accessibility label is the front face's label, amount and line, then "Double-tap to see
  what you're owed." (or "…what you owe."). It has no button role when `back` is null.
- Flip sequence, as the spec gives it:
  1. paws fade;
  2. the head translates down, inside a clip at the coin's top;
  3. scaleX goes 1 → 0, faces swap, scaleX goes 0 → 1;
  4. the head returns with an overshoot.
  Taps during a flip are ignored.
- With `AccessibilityInfo.isReduceMotionEnabled()` true, the faces cross-fade and the cat doesn't move.
- Home order, top to bottom:
  1. the greeting, from `useLoad(() => ledger.GET("/me"))`, showing nothing until it loads;
  2. `OfflineNote`;
  3. `WaitingToSync items={queue} showGroup`;
  4. the coin, or `Welcome`;
  5. `TellKitty`;
  6. `TopGroups`.
  Pull to refresh syncs, then reloads, as the groups list does today.
- The coin face is drawn in `c.card`, with a `c.border` rim, so it works in dark mode.
- `TopGroups`: up to 3 groups, sorted by the largest absolute net in any currency, plus a "See all" link to `/groups`.
- Home only shows `TellKitty` (the titled card, then `PlainEntry`) when `groupCount > 0`.
- `Welcome` (when `groupCount === 0`):
  - the sleeping cat on an "All square" coin;
  - the headline and body copy;
  - the "Start a group" button (to `/groups/new`; disabled offline with "Needs a connection");
  - the "Join with an invite link" button (to `/join`);
  - the AI line.
- `join.tsx`: one field and a "Join" button. A valid token replaces the screen with `/invite/<token>`. Anything else
  shows the error copy.

- [ ] **Step 1: Write failing tests** (home.test.tsx), against the fake ledger:
  - Groups owing R367 show "You owe" and `fmt(36700,"ZAR")`.
  - Pressing the coin shows "You're owed" (with reduce motion mocked to `true`, so there are no timers).
  - Pressing again during a flip (reduce motion `false`, fake timers) doesn't double-flip.
  - Empty `/groups` shows "Start your first group" and "Join with an invite link", and has no "Tell Kitty".
  - With groups, "Tell Kitty" and the explainer show.
  - "See all" goes to `/groups`.
  - Groups cached and the next load failing offline shows the coin and the "Offline" note (Review Focus 1).
  - "Set a limit" goes to `/limit`.
- [ ] **Step 2: Write failing tests** (join.test.tsx):
  - pasting `kitty://invite/tok1` and pressing Join opens `/invite/tok1`;
  - `hello` shows the error copy.
- [ ] **Step 3: Run them and see them fail.** Run `pnpm test -- home join`. Expected: FAIL.
- [ ] **Step 4: Implement the components and screens.**
- [ ] **Step 5: Run the full suite and typecheck.** Expected: all pass.
- [ ] **Step 6: Commit.** Message: `feat(mobile): home screen with the owe/owed coin and a first-sign-in welcome`

### Task 9: Me tab owing limit

**Files:**
- Create: `apps/mobile/src/app/(app)/limit.tsx`
- Modify: `apps/mobile/src/app/(app)/(tabs)/account.tsx`
- Test: `apps/mobile/test/account.test.tsx`

**Interfaces:**
- Consumes: `useOwingLimit`, and `coinTotals(...).main` from the cached `groups` load.
- Me tab: the "Owing limit" row shows the formatted limit, or "Off" (including when the limit's currency isn't the
  main one), and links to `/limit`.
- `limit.tsx`:
  - an amount field in the main currency, using the same amount parsing as the expense form;
  - "Save" stores `{ currency: main, minor }` and goes back;
  - "Turn off" clears and goes back;
  - zero or an invalid amount shows the form's usual error.

- [ ] **Step 1: Write failing tests.**
  - The row shows "Off".
  - Setting R1,000 then going back makes the row show `fmt(100000,"ZAR")`.
  - Turning it off shows "Off".
  - "0" doesn't save.
- [ ] **Step 2: Run them and see them fail.** Run `pnpm test -- account`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the full suite.** Expected: all pass.
- [ ] **Step 5: Commit.** Message: `feat(mobile): set an owing limit from the Me tab`

### Task 10: App icon

**Files:**
- Create: `docs/design/mascot/export_icon.py`. It renders the icon pose at 1024×1024:
  - `icon.png`, on `#ffedd5`;
  - `adaptive-foreground.png`, transparent, with the art scaled into the centre 66% safe zone;
  - `adaptive-monochrome.png`, the silhouette in white on transparent.
- Create: `apps/mobile/assets/icon/` (those three PNGs)
- Modify: `apps/mobile/app.config.ts`
- Test: `apps/mobile/test/app-config.test.ts`

- [ ] **Step 1: Write a failing test.** `config.icon` is `"./assets/icon/icon.png"`, and `config.android.adaptiveIcon`
  equals `{ foregroundImage: "./assets/icon/adaptive-foreground.png", monochromeImage: "./assets/icon/adaptive-monochrome.png", backgroundColor: "#ffedd5" }`.
- [ ] **Step 2: Run it and see it fail.** Run `pnpm test -- app-config`. Expected: FAIL.
- [ ] **Step 3: Write and run `export_icon.py`, then update `app.config.ts`.**
- [ ] **Step 4: Check the size.** Downscale `icon.png` to 48 px, look at it, and confirm the cat and coin still read.
  Note the result in the commit body.
- [ ] **Step 5: Run the tests.** Expected: PASS.
- [ ] **Step 6: Commit.** Message: `feat(mobile): the hugging-cat app icon`

### Task 11: Check on a phone

- [ ] **Step 1: Run the full checks.** Run `pnpm test` and `pnpm typecheck` in `apps/mobile`. Expected: all pass.
- [ ] **Step 2: Rebuild the dev client.** Run `pnpm android`. From a worktree, follow the repo's notes on building
  Android from a worktree.
- [ ] **Step 3: Work through the spec's "Done when" checks**, in light and dark mode:
  - the tabs work;
  - group, invite, draft, table and notification links open;
  - the coin flips;
  - a brand-new account sees the welcome;
  - the icon reads at home-screen size;
  - Home works offline from cache.
  Report anything that fails, with a screenshot.
