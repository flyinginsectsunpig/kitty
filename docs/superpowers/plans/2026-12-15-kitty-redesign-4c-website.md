# Kitty redesign, piece 4c: the website, implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The website gets the new look: a group is a table with its people round it and the cat dealing slips, with one thing at a time
beside it, and on a phone it looks like the app.

**Architecture:** A group's pages move into a route group, `groups/[id]/(group)/`, whose layout holds the table and stays on screen while the
tabs change beside it. Saving goes through server actions that return a result instead of redirecting, and refresh the layout. What to show
and when is worked out by small pure functions (`seating`, `sceneReducer`, `newsFrom`, `levelShares`, …), tested without a browser; the
browser's own Web Animations play the moments. The app's plain logic and the cat's drawings move to `packages/core`, used by both.

**Tech Stack:** Next.js 16.5, React 19.3, Tailwind 4.3, Vitest (`react-dom/server` to check markup), Playwright, SignalR, `qrcode`; .NET,
EF Core and Postgres for the colour. Everything is already installed.

**Spec:** `docs/superpowers/specs/2026-12-15-kitty-redesign-4c-website-design.md` ("§" below means its sections). Looks, sizes, easings and
placements come from `docs/design/website/7-every-page.html` ("the mockup"): open it, and read its code for exact values. The spec wins
where they differ.

## Global Constraints

- **Dependencies:** none new. **Server change:** only the group's colour (Task 1).
- **Addresses:** none changes. `?error=`, `?draft=1`, `?payer=`, `?cursor=`, `?g=`, `?next=` keep working.
- **Wide** means wider than 860 px. At 860 px and below there is no table, except on Who pays? and the front page.
- **Colours:** `sky`, `violet`, `pink`, `indigo`, `teal`, with `GROUP_COLOURS`' values. Orange buttons are `#ea580c` with white text. Text is at
  least 4.5:1. Dark mode never uses a darkened orange or brown.
- **Figures** are exact, in tabular figures, never counted up, never covered. Two currencies are never added together.
- **Moments** play once, after the server has said it saved, in about 2 seconds, never loop, never block a click or a key, and don't play
  with reduced motion.
- **Keyboard:** everything can be reached and done without a mouse. Nothing is available only by pointing. N and / are shown on their buttons.
- **Copy** is the spec's, word for word. "Today's words" means the existing string: reuse it. `SCAN_PRIVACY_NOTE` and the Tell Kitty
  `NOTICE` are shown unchanged.
- **Wrapped looks the same as before**, font included. It keeps the old utilities (`card`, `btn-*`, `field`, `label`) and `GroupNav`.
- **No `innerHTML`** or `dangerouslySetInnerHTML` (the mockup uses it; the product doesn't).
- **Before writing web code**, read `apps/web/AGENTS.md` and the guide for what you're using in `apps/web/node_modules/next/dist/docs/app/`.
- **Branch:** `claude/gracious-yalow-3cd8ef`, one PR. Conventional commits, at least one per task, with no Claude credit of any kind. Stage
  named files only. Never commit `apps/web/next-env.d.ts`. Nothing is pushed without the owner's yes.
- **Existing tests** whose words or layout change are updated in the task that changes them, never deleted.
- **Commands** (from the repo root): `corepack pnpm --filter web test`, `… --filter web typecheck`, `… --filter @kitty/core test`,
  `… --filter mobile test`, `corepack pnpm -r typecheck`, `dotnet test services/ledger` (needs Docker), `corepack pnpm e2e` (needs Docker; it
  starts and removes its own stack). Anything over two minutes runs in the background. Don't stop containers you didn't start.

## Review Focus

1. **The reply to a save is lost and the person presses again:** one expense or payment, and one stamp, not two (Task 6).
2. **The tab is in the background while a moment plays,** so its animation never reports finishing: the right balance must still appear
   (Task 6).
3. **Names of 40 letters and amounts like R 1 234 567,89** at the seats and in the middle: cut or wrapped, never overlapping (Task 4).
4. **A currency without cents** (¥1 000 is 1 000, not 100 000): levelled shares, "each", the try-it table and amounts in boxes (Tasks 7, 18).
5. **A tab left open overnight,** signed out meanwhile: asking for news must not send the page anywhere or lose what's typed (Task 12).

## Files

| Where | What |
|---|---|
| `packages/core/src/group/{colour,hash,standing,transfers,days,totals}.ts`, `dates.ts`, `amount.ts` | Moved from the app: colour, balance words, payments, days, totals, dates, amounts in boxes |
| `packages/core/src/bill/{stage,tip,name,scan}.ts` | Moved from the app: a bill's stages, tips, made-up name, second photo |
| `packages/core/src/art/` (import `@kitty/core/art`) | The cat's drawings, one copy |
| `apps/web/src/fonts/` | Plus Jakarta Sans (the app's three files and `OFL.txt`) |
| `apps/web/src/components/frame/` | `Halves` (two halves or the phone's band), `AccountMenu`, `Message` |
| `apps/web/src/components/ui/` | `Icon`, `Face`, `Cat`, `Menu`, `ConfirmInline`, `ColourDots` |
| `apps/web/src/components/table/` | `Table` (oval, cat, seats, middle), `Seat`, `moments.ts` (plays them) |
| `apps/web/src/components/group/` | `GroupScene` (the layout's client side), `GroupSwitcher`, `PersonMenu`, `Tabs`, `ExpenseList`, `SettleCards`, `People`, `Activity` |
| `apps/web/src/components/bill/` | Replaces today's `components/table/*`: `useHostBill`, `HostBill`, `BillSlip`, `SplitPanel`, `FriendBill`, `JoinBill` |
| `apps/web/src/lib/` | Pure: `table-size`, `seating`, `scene`, `moments`, `news`, `level`, `person-menu`, `keys`, `saved` |
| `apps/web/src/hooks/` | `useSave`, `useNews`, `useReducedMotion`, `useWide` |

**Order:** 1 → 2 → 3 → 4 → 5 → 6 come first, in that order. 7 to 14 need them; 15 → 16 → 17 go together; 18 needs 4 and 6; 19 is last. The
browser tests are red from Task 5 until Task 13, so `pnpm e2e` runs at the end of Tasks 13, 17 and 19.

---

### Task 1: A group's colour, on the server

**Files:**
- Modify: `services/ledger/src/Kitty.Ledger/Data/Entities/Entities.cs`, `Data/LedgerDbContext.cs`, `Features/Groups/GroupDtos.cs`,
  `Features/Groups/GroupEndpoints.cs`
- Create: a migration `AddGroupColour` in `Data/Migrations/`
- Regenerate: `services/ledger/openapi/ledger.json` (`KITTY_UPDATE_OPENAPI=1 dotnet test`), `packages/api-client/src/schema.d.ts`
- Modify: `packages/core/src/activity.ts`
- Test: `services/ledger/tests/Kitty.Ledger.IntegrationTests/GroupTests.cs`, `packages/core/test/activity.test.ts`

**Interfaces (produces):** `CreateGroupDto(Guid Id, string Name, string BaseCurrency, string? Colour = null)`,
`UpdateGroupDto(string? Name = null, string? Colour = null)`, `Colour` (`string?`) last on `GroupDto` and `GroupSummaryDto`. In TypeScript:
`colour: null | string`.

- [ ] **Step 1: Write the failing ledger tests**

```csharp
[Fact] public async Task A_group_keeps_the_colour_it_was_made_with()
// POST {id, name, baseCurrency, colour:"teal"} → GET /groups/{id} and GET /groups both say "teal"
[Fact] public async Task A_group_made_without_a_colour_has_none()        // the old app's request: colour is null in both
[Fact] public async Task The_colour_changes_without_the_name()           // PATCH {colour:"pink"} → name unchanged, "pink"
[Fact] public async Task Renaming_keeps_the_colour()                     // PATCH {name:"New"} as the old app sends it → colour still "teal"
[Theory, InlineData("red"), InlineData("SKY"), InlineData("")]
public async Task Any_other_colour_is_refused(string colour)             // 400 validation_failed on POST and on PATCH, and nothing changed
[Fact] public async Task Changing_nothing_is_refused()                   // PATCH {} → 400 validation_failed
[Fact] public async Task The_activity_says_only_what_changed()
// PATCH {colour:"pink"} → newest entry: entityType group, updated, before {colour:"teal"}, after {colour:"pink"}, no name in either
```

- [ ] **Step 2: Run them.** `dotnet test services/ledger --filter GroupTests` → the new tests fail.
- [ ] **Step 3: Implement.** Column `Colour`, nullable, max length 10, no default and no back-fill. The allowed words live in one
  `GroupColours.All` set beside the DTOs. In `UpdateAsync`, record `name` and `colour` in the audit snapshots only when they were sent and
  changed; when the values sent are the same as before, return the group without an audit record.
- [ ] **Step 4: Create the migration** with `dotnet ef migrations add AddGroupColour` (one `AddColumn`, nothing else). It runs only against the
  tests' own databases here.
- [ ] **Step 5: Run `dotnet test services/ledger`** → all pass. Regenerate both API files; `corepack pnpm -r typecheck` passes.
- [ ] **Step 6: Write the failing Activity tests**

```ts
// group updated, after {colour:"pink"}               → "Sipho changed the group's colour"
// the same by me                                     → "You changed the group's colour"
// after {name:"Cape Town", colour:"pink"}            → "Sipho renamed the group to Cape Town"
```

- [ ] **Step 7: Implement in `activityLine`, run the core tests, commit**

```bash
git commit -m "feat(ledger): a group can have a colour"
```

---

### Task 2: The app's plain logic moves to the shared package, and the app shows the saved colour

**Files:**
- Move (with `git mv`) from `apps/mobile/src` to `packages/core/src`: `groups/standing.ts`, `groups/transfers.ts`, `groups/days.ts`,
  `home/totals.ts`, `lib/hash.ts` → `group/`; `table/{stage,tip,name,scan}.ts` → `bill/`; `lib/day-month.ts` → `dates.ts`; `lib/amount.ts` →
  `amount.ts`. Split `groups/colour.ts`: the data and `groupColour` → `group/colour.ts`; `bandColours`, `useBand`, `useSky` stay.
- Move their tests from `apps/mobile/test` to `packages/core/test` (`group-standing`, `group-transfers`, `group-days`, `day-month`,
  `home-totals`, the pure parts of `table-logic` and `group-colour`), ported from Jest to Vitest with the same assertions
- Modify: `packages/core/src/index.ts`; every import in `apps/mobile`; `apps/web/src/lib/day-month.ts` is deleted, its users import from core
- Modify the 13 `useBand` call sites in `apps/mobile/src`

**Interfaces (produces, from `@kitty/core`):** the existing names and signatures, unchanged, except:

```ts
export type ColourName = "sky" | "violet" | "pink" | "indigo" | "teal";
/** The saved colour; none, or a word this version doesn't know: worked out from the id, as before. */
export function groupColour(group: { id: string; colour?: string | null }): GroupColour;
// apps/mobile
export function useBand(group: { id: string; colour?: string | null }): BandColours;
```

- [ ] **Step 1: Write the failing tests** in `packages/core/test/group-colour.test.ts`

```ts
expect(groupColour({ id, colour: "teal" }).name).toBe("teal");
for (const colour of [null, undefined, "chartreuse"]) expect(groupColour({ id, colour })).toEqual(groupColour({ id }));
// and the existing id → colour expectations, kept exactly: nobody's group changes colour today
```

  In `apps/mobile/test/group-home.test.tsx` (or `dark-mode`): a group whose saved colour differs from its id's shows the saved one, and a
  group from the offline cache without the field still shows its id's.
- [ ] **Step 2: Run** `corepack pnpm --filter @kitty/core test` → fails, nothing to import.
- [ ] **Step 3: Move and rewire.** The app's behaviour doesn't change. `packages/core` stays free of React and of the app's theme. If a moved
  type's name clashes in the index, rename the newcomer, not the old one.
- [ ] **Step 4: Run** core and mobile tests and `corepack pnpm -r typecheck` → all pass.
- [ ] **Step 5: Commit** as `refactor: share the app's plain logic` and `feat(mobile): show a group's saved colour`.

---

### Task 3: The new frame, the font, the faces and the cat

**Files:**
- Move: `apps/mobile/src/mascot/{art.generated,types}.ts` → `packages/core/src/art/`, with `index.ts` and an `"./art"` entry in
  `packages/core/package.json`'s `exports`; `drawnViewBox` and `boxHeight` from the app's `CatArt.tsx` go there too. Update the app's imports,
  and the output path in `docs/design/mascot/export_svg.py`.
- Create: `apps/web/src/fonts/*`, `components/frame/{Halves,AccountMenu,Message}.tsx`, `components/ui/{Icon,Face,Cat,Menu,ConfirmInline}.tsx`,
  `hooks/{useWide,useReducedMotion}.ts`, `app/not-found.tsx`, `app/error.tsx`, `app/groups/[id]/wrapped/layout.tsx`
- Modify: `app/layout.tsx`, `app/globals.css`, `apps/web/vitest.config.ts` (include `test/**/*.test.{ts,tsx}`)
- Test: `apps/web/test/frame.test.tsx`, `apps/web/test/colours.test.ts`

**Interfaces (produces):**

```tsx
<Halves colour={ColourName} left={ReactNode} title?={string} back?={string}>{right}</Halves>  // renders header, both halves, data-colour
<Face id={string} name={string} size={number} />                                   // the app's face colours and initial
<Cat layer={keyof typeof art} tint?={Record<string, string>} className?={string} />             // aria-hidden svg
<Menu label={string} items={MenuItem[]} onClose={() => void} />                    // role=menu, arrows, Home/End, Esc, focus returns
<ConfirmInline ask={string} yes={string} onYes={() => void}>{button}</ConfirmInline>           // "Delete, which asks first"
<Icon name={IconName} size={number} />                                             // the mockup's icon set, as paths
useWide(): boolean    useReducedMotion(): boolean                                  // both false on the server, right after mount
```

- [ ] **Step 1: Write the failing tests**

```ts
// colours.test.ts: reads globals.css and checks --band and --accent for every [data-colour] against GROUP_COLOURS, light and dark;
// and 4.5:1 for text, muted, owes, owed and accent on each band, card and page background, in both modes.
// frame.test.tsx (renderToStaticMarkup): Halves has a link "Kitty" before everything else, to /groups signed in and / signed out;
// the account menu holds Your groups, Notifications, Sign out; Cat is aria-hidden; not-found has a way back.
```

- [ ] **Step 2: Run** `corepack pnpm --filter web test` → the new files fail.
- [ ] **Step 3: Implement.**
  - CSS: variables `--band --accent --table --text --muted --owes --owed --card --line` set by `[data-colour]`, with a dark block under
    `prefers-color-scheme: dark`. `@custom-variant wide (@media (width > 860px))`. New utilities get new names (`panel`, `go`, `quiet`,
    `box`); the old ones aren't touched.
  - Font: `next/font/local` in the root layout as a variable, applied by `Halves`, so Wrapped keeps the system font.
  - The root layout keeps only `html`, `body`, the font and metadata. `wrapped/layout.tsx` puts back today's `max-w-xl` column with the new
    header above it. Every other page goes in `Halves`; until its own task it keeps its contents on the right, with a plain band on the left.
  - Halves: the left half is sticky at full height; the right half's contents are at most 900 px wide, centred. Sizes grow with the screen as
    in the mockup's `size()`.
- [ ] **Step 4: Run** web tests and typecheck, mobile tests, and `corepack pnpm --filter web build` → all pass. Compare Wrapped with a
  screenshot taken before this task, light and dark, phone and wide: only the header differs.
- [ ] **Step 5: Commit** as `refactor: one copy of the cat's drawings` and `feat(web): the new frame`.

---

### Task 4: The table: its size, who sits where, and the middle

**Files:**
- Create: `apps/web/src/lib/{table-size,seating}.ts`, `components/table/{Table,Seat}.tsx`
- Test: `apps/web/test/{table-size,seating}.test.ts`, `apps/web/test/table.test.tsx`

**Interfaces:**
- Consumes: `standing`, `sortedTransfers` (core), `Cat`, `Face`
- Produces:

```ts
export type TableSize = { w: number; h: number; k: number; ox: number; oy: number; ow: number; oh: number; cx: number; cy: number; room: number };
export function tableSize(width: number, height: number, seats: number): TableSize;                       // the mockup's size() and room rule
export function seatSpots(seats: number, size: TableSize): { x: number; y: number }[];                    // index 0 is the bottom, then clockwise
export type Seating = { seats: string[]; folded: number; label: "everyone" | "more" | null };            // seats[0] is me
export function seating(o: { memberIds: string[]; meId: string; balances: BalancesDto; baseCurrency: string; room: number; open: boolean; all: boolean }): Seating;
export type SeatView = { id: string; name: string; tag?: { text: string; tone: "owes" | "owed" | "plain" }; off?: boolean; onClick?: () => void; menu?: ReactNode };
export type CatPose = "awake" | "asleep" | "box" | "bowl";
// Table.tsx
export type TableHandle = { layer: HTMLElement; size: TableSize; at(memberId: string | "cat"): { x: number; y: number } };
<Table seats={SeatView[]} fold={{ count: number; label: "everyone" | "more" | "fewer"; onClick: () => void } | null} middle={ReactNode} cat={CatPose} lookAt={string | null} ref={TableHandle} />
```

- [ ] **Step 1: Write the failing tests**

```ts
// seating: me + [a, b, c, d]; I owe a R100, b owes me R300, nothing with c or d
seating(base)                        // { seats: [me, "b", "a"], folded: 2, label: "everyone" }
seating({ ...base, open: true })     // { seats: [me, "b", "a", "c", "d"], folded: 0, label: null }   (the table then offers "Fewer")
seating({ ...base, all: true })      // the same: while an expense is being added
// only c is left over                → c gets a seat, folded 0
// I'm square, 7 in the group         → all 7 seated; 9 in the group → 7 places in all: me, 5 others, and "+3 Everyone"
// open, 12 in the group, room 8      → 8 places in all, the last is { folded: 5, label: "more" }
// more people to settle with than room → biggest first, the rest "more"
// two currencies                     → the group's own currency first by amount, then the other; never compared with each other
// me alone                           → { seats: [me], folded: 0, label: null }
// seatSpots: for 1 to 12 seats, at 420×560, 640×640 and 960×900: every pair at least 104·k px apart across or 92·k px down, and all
// inside the stage; tableSize(...).room never asks for more than that allows
// table.test.tsx: "owes R 2 240,00" / "is owed R 4 680,00" / nothing when square; a 40-letter name has the class that cuts it and its full
// text as the label; the cat comes before the seats and is aria-hidden; the fold reads "+2 Everyone"; DOM order is me, then clockwise
```

- [ ] **Step 2: Run** → fail. **Step 3: Implement**, porting `size()`, `seats()` and the perimeter layout from the mockup. The stage measures
  itself with `ResizeObserver`; its height comes from CSS so nothing jumps, and it stays invisible until measured. "R 1 234 567,89" shrinks to
  fit the middle and never wraps inside the figure.
- [ ] **Step 4: Run** web tests and typecheck → pass. **Step 5: Commit** `feat(web): a table with seats`.

---

### Task 5: A group's pages share the table, and the list of expenses

**Files:**
- Create: `app/groups/[id]/(group)/layout.tsx`, `components/group/{GroupScene,Tabs,ExpenseList}.tsx`, `lib/paid-by.ts`
- Move into `(group)/`, addresses unchanged: `page.tsx`, `settle/`, `members/`, `activity/`, `expenses/`, `recurring/`. `actions.ts`, `roulette/`,
  `table/` and `wrapped/` stay where they are.
- Modify: `lib/group-context.ts` (wrap `loadGroup` in React's `cache`, so layout and page ask once)
- Test: `apps/web/test/{group-page,paid-by}.test.tsx`

**Interfaces (produces):**

```ts
export type SceneData = { group: GroupDto; meId: string; meUserId: string; balances: BalancesDto; hasExpenses: boolean; groups: GroupSummaryDto[]; newestActivity: string[] };
/** For anything inside the layout. */
export function useScene(): {
  data: SceneData;                                  // what's shown now (Task 6 holds it back while a moment plays)
  point(shares: { memberId: string; minor: number }[] | null, currency?: string): void;   // pointing at an expense
  table(over: { middle: ReactNode; all: boolean } | null): void;                            // the form takes the middle over
  look(memberId: string | null): void;                                                      // the cat's eyes
  say(message: string, tone?: "good" | "bad"): void;
};
// ExpensePage: the API's page of expenses, { items, nextCursor }
export async function paidBy(load: (cursor?: string) => Promise<ExpensePage>, memberId: string, cursor?: string): Promise<ExpensePage>; // at most 5 pages of 100
```

- [ ] **Step 1: Write the failing tests** (static markup): the tabs are links to the four addresses and mark the current one; the middle follows
  `standing` for owe, owed, mixed (two currencies, each with its own line), square, all square and nothing, with **Settle up** or **Add the first
  expense**; rows come under "Today", "Yesterday" and dates (`byDay`), each with who paid, "Your share R 160,00" or "Not involved", and both
  amounts for another currency; bills being split link to the host's page or `/t/…?g=` as today; "Repeating" is last; "Older expenses" is a link to
  `?cursor=…` that adds the next page below when clicked, and still opens by its address; `?by=<member>` shows "What Sam paid" with "Show everything". `paidBy` stops after five pages and passes the cursor on.
- [ ] **Step 2: Run** → fail.
- [ ] **Step 3: Implement.** The layout (server) loads `SceneData`; `GroupScene` (client) renders `Halves` with the table, Tell Kitty's place and the
  three links (Split a bill, Who pays?, Wrapped) on the left. On a phone: the band with the group's name, tabs and answer, then the debts
  (`debtRows`), then the page. Under the middle, the converted total and "older expenses have no rate yet" line stay, in today's words.
  Pointing at or focusing an expense calls `point`.
- [ ] **Step 4: Run** web tests and typecheck; open a group on the local stack, change tabs: the table doesn't reload, Back works, each tab opens
  by its address. **Step 5: Commit** `feat(web): a group is a table`.

---

### Task 6: Saving, and what the cat does afterwards

**Files:**
- Create: `lib/{saved,scene,moments}.ts`, `components/table/moments.ts`, `hooks/useSave.ts`
- Modify: `app/groups/[id]/actions.ts` (return results instead of redirecting), `GroupScene.tsx`, `Table.tsx`
- Test: `apps/web/test/{saved,scene,moments}.test.ts`

**Interfaces (produces):**

```ts
export type Saved<T = null> = { ok: true; data: T } | { ok: false; error: string };          // what every action returns
export function nextKey(key: string, result: Saved<unknown> | "lost", fresh: () => string): string;  // kept for "lost", unexpected, request_in_progress, 5xx
export function useSave(): { busy: boolean; error: string | undefined; save<T>(send: (key: string) => Promise<Saved<T>>): Promise<T | null> };

export type Moment =
  | { kind: "expense"; payerId: string; shares: { memberId: string; minor: number }[]; currency: string }
  | { kind: "payment"; fromId: string; toId: string; minor: number; currency: string }
  | { kind: "reminder"; memberId: string };
export type Note = { moment: Moment | null; message: string };
export const notes: { leave(groupId: string, note: Note): void; take(groupId: string): Note | null; subscribe(fn: () => void): () => void };
export type Step = "box" | "coin-in" | "deal" | "slip" | "stamp" | "coin-across" | "slips-back" | "sleep" | "bell";
export function steps(m: Moment, before: StandingKind, after: StandingKind): Step[];

export type SceneState = { shown: SceneData; latest: SceneData; holds: number; playing: Note | null };
export type SceneEvent = { type: "data"; data: SceneData } | { type: "hold" } | { type: "release" } | { type: "play"; note: Note } | { type: "done" };
export function sceneReducer(s: SceneState, e: SceneEvent): SceneState;

export function play(table: TableHandle, steps: Step[], moment: Moment, signal: AbortSignal): Promise<void>;  // components/table/moments.ts
```

- [ ] **Step 1: Write the failing tests**

```ts
// nextKey: "lost" → same key; { error: "request_in_progress" } and "unexpected" → same; { error: "validation_failed" } → fresh; ok → fresh
// scene: hold, then new data → shown is still the old balance; release → shown is the latest, at once
//        play while holding → shown stays old until "done", then the latest, even if two more "data" arrived meanwhile
//        a second play ends the first: shown is the latest before the new one starts
//        data with nothing held → shown straight away
// steps: expense, before "owe"            → ["coin-in", "deal"]
//        expense, before "nothing"        → ["box", "coin-in", "deal"]
//        payment, after "owe"             → ["slip", "stamp", "coin-across"]
//        payment, after "allSquare"       → ["slip", "stamp", "coin-across", "slips-back", "sleep"]
//        reminder                         → ["bell"]
// notes: take gives a note once; a second take is null; a note left before the group's page opens is there when it does
// play (fake animations): total planned time ≤ 2400 ms for 12 people; aborting ends it straight away; an animation whose `finished` never
//        settles still ends within 3 s; with reduced motion it resolves at once and no element is added
```

- [ ] **Step 2: Run** → fail.
- [ ] **Step 3: Implement.**
  - Actions: `saveExpense`, `saveRecurring`, `changeRecurring`, `deleteExpense`, `addPlaceholder`, `createInvite`, `updateMyDetails`, `recordSettlement`,
    `deleteSettlement`, `remindMember` return `Saved<…>` and call `revalidatePath(`/groups/${groupId}`, "layout")` when they saved. `saveExpense`
    returns the ledger's expense, so the slips show the server's shares. The client moves to the next page itself. A form that isn't rewritten yet gets a small wrapper that redirects as
    before; Tasks 7, 8 and 10 remove them.
  - `useSave` holds the scene while it sends, so a new balance can't flash up before the cat has dealt it, and ignores a second press.
  - Slips and coins are React elements on a layer over the table, moved with `element.animate`, using the mockup's `deal`, `settle`, `clear` and
    `nudge` for paths and easings. The middle's words fade out first. A click or a key elsewhere never waits; another save aborts the first.
  - The message goes in one `role="status"`, with the new balance (`standing().spoken`); the layer is `aria-hidden`.
  - The cat's eyes follow `lookAt`; asleep only at `allSquare`, in its box only at `nothing`.
  - On a phone, the paw leaves "Paid" on the card and the coin drops to the cat, from the mockup's phone versions.
- [ ] **Step 4: Run** web tests and typecheck → pass. **Step 5: Commit** `feat(web): the cat deals what you save`.

---

### Task 7: Adding, editing and repeating an expense

**Files:**
- Create: `lib/level.ts`; rewrite: `components/ExpenseForm.tsx`
- Modify: `(group)/expenses/new/page.tsx`, `(group)/expenses/[expenseId]/edit/page.tsx`, `(group)/recurring/[scheduleId]/page.tsx`
- Test: `apps/web/test/level.test.ts`, `apps/web/test/expense-form.test.tsx`

**Interfaces (produces):**

```ts
export type Share = { memberId: string; minor: number };
/** The shares someone typed stay; the rest of the total is split equally over the others. */
export function levelShares(totalMinor: number, included: string[], typed: Record<string, number>): Share[];
/** 0 when it adds up, more than 0 still to split, less than 0 too much. */
export function leftOver(totalMinor: number, shares: Share[]): number;
/** The form's state for the ledger: nothing typed is "equal", something typed is "exact". */
export function withShares(state: ExpenseFormState, typed: Record<string, number>): ExpenseFormState;
```

- [ ] **Step 1: Write the failing tests**

```ts
levelShares(64000, [a, b, c, d], {})                 // 16000 each, and the same cents as previewSplit's equal split
levelShares(64000, [a, b, c, d], { b: 20000 })       // b 20000; the others sum to 44000 and differ by at most 1
levelShares(100, [a, b, c], {})                      // ¥100: 34, 33, 33
leftOver(64000, levelShares(64000, [a, b], { a: 30000, b: 32000 }))   // 2000 → "R 20,00 still to split"
leftOver(64000, levelShares(64000, [a, b], { a: 40000, b: 30000 }))   // -6000 → "R 60,00 too much"
withShares(state, {}).method === "equal";  withShares(state, { b: 20000 }).method === "exact"   // every included person's value as inBox text
// taking someone out drops what was typed for them; "Make it equal again" empties typed
// form markup: a saved amount opens as "640,00" and ¥1000 as "1000"; a saved "exact" expense opens with its shares typed; percent and shares
// open with − and +; Currency EUR in a ZAR group shows the rate, "≈" amount and rate box; the problem is the element just before Save;
// payer from ?payer=; a draft fills it in and says "Your AI assistant filled this in. Nothing is saved until you press Save."
// itemized: only Delete, with today's explanation
```

- [ ] **Step 2: Run** → fail.
- [ ] **Step 3: Implement** to the mockup. ("Still to split" isn't a sentence Kitty has today, whatever the spec says; it and "too much" are new,
  and used only when the amounts don't add up.) Everything the form sends stays what it sends today: the rate rules, `dateLocked`, `required`,
  `kind`, `version`. While it's open: `useScene().table({ all: true, middle })` with the total and "R 160,00 each" or "Split 4 ways"; clicking a
  seat takes someone out or in. Save → `useSave` → `notes.leave(groupId, { moment, message: "Expense saved." })` → the list. Editing, repeating,
  pausing and deleting leave a message without a moment. Delete and Stop repeating ask first.
- [ ] **Step 4: Run** web tests and typecheck. On the local stack: add, edit, repeat, and the draft link. **Step 5: Commit**
  `feat(web): the new expense form`.

---

### Task 8: Settle up

**Files:**
- Create: `components/group/SettleCards.tsx`; modify: `(group)/settle/page.tsx`, `components/{CoversPicker,ForeignSettleFields}.tsx`
- Test: `apps/web/test/settle.test.tsx`

**Interfaces:** consumes `payCards`, `finish`, `transferKey` (core), `useSave`, `notes`. Cards have `id={`pay-${transferKey(t, 0)}`}`, so Task 9 can
open one.

- [ ] **Step 1: Write the failing tests** (static markup): mine first and full width, orange only on mine; payment details with Copy, or "Sipho
  hasn't added payment details yet."; What it covers with the ticks' hidden `cover` fields as today; the rate fields only for another currency;
  Remind once per person, only with an account, only when they owe me; "About ZAR in total" only with more than one currency; Paid shows at most
  20, each with Delete that asks first; "All square" with "Nobody owes anybody anything."; "Nothing to settle yet." `?settled=1`, `?reminded=1`
  and `?deleted=1` from an old tab still show their messages.
- [ ] **Step 2: Run** → fail. **Step 3: Implement.** The stamped card stays in its place until its moment is done (`payCards`). **Step 4: Run** and
  look at it. **Step 5: Commit** `feat(web): the new Settle up`.

---

### Task 9: The person menu, the drop-down, the colour, and the keys

**Files:**
- Create: `lib/{person-menu,keys}.ts`, `components/group/{PersonMenu,GroupSwitcher}.tsx`, `components/ui/ColourDots.tsx`
- Modify: `GroupScene.tsx`, `app/groups/[id]/actions.ts` (`setColour(groupId, colour, key): Promise<Saved>`)
- Test: `apps/web/test/{person-menu,keys,colour-dots}.test.ts(x)`

**Interfaces (produces):**

```ts
export type PersonAction =
  | { do: "copy"; text: string } | { do: "paid"; transfer: Transfer } | { do: "settle"; at: string } | { do: "remind"; memberId: string }
  | { do: "go"; href: string };
export function personMenu(o: { groupId: string; baseCurrency: string; meId: string; person: MemberDto; balances: BalancesDto }): { label: string; action: PersonAction }[];
export type Key = "add" | "groups" | "tell" | "close";
export function keyFor(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }, typing: boolean): Key | null;
<ColourDots value={ColourName} onPick={(c: ColourName) => void} label={string} />     // a radiogroup of five
```

- [ ] **Step 1: Write the failing tests**

```ts
// I owe Sipho one ZAR payment, he has details → ["Copy payment details", "I've paid Sipho", "Add an expense with Sipho", "Show what Sipho paid"]
// the same without details                    → no copy row
// two payments between us, or one in EUR      → "I've paid Sipho" is { do: "settle", at } instead of { do: "paid" }
// Sam owes me and has an account              → "Remind Sam", "Sam has paid me", …
// Gran owes me, no account                    → no Remind; "Invite Gran to Kitty" last
// Square with them                            → only the last two or three
// me                                          → "Add something you paid", "Show what you paid", "Change your details"
// keyFor: n/N add, g/G groups, "/" tell, Escape close; null while typing (Escape still closes), and with Ctrl, Cmd or Alt
// colour: shown at once; on failure goes back and says so; a second pick before the first answers ends on the second
```

- [ ] **Step 2: Run** → fail.
- [ ] **Step 3: Implement.** "I've paid" records the whole payment with no covers through `recordSettlement` and leaves the payment's note. Reminding
  shows today's words, also for "already reminded today". "Add an expense with Sam" is `/expenses/new?with=<id>` (read by `expenses/new/page.tsx`): only you and Sam are ticked.
  The menu sits beside the seat and stays on screen; the drop-down lists groups with their amounts, a tick, New group, and the dots. Opening
  either closes the other.
- [ ] **Step 4: Run**, then do every row with the keyboard only on the local stack. **Step 5: Commit** `feat(web): menus at the table`.

---

### Task 10: People and Activity

**Files:**
- Create: `components/group/{People,Activity}.tsx`; modify: `(group)/members/page.tsx`, `(group)/activity/page.tsx`
- Test: `apps/web/test/{people,activity-page}.test.tsx`

- [ ] **Step 1: Write the failing tests:** adding by name; the invite link with Copy, and "Invite link ready"; details or "No payment details yet";
  **Invite** only for people without an account; **Change** opens your own row in place with name and details; the colour dots are here on a phone
  only; `?invite=` and `?saved=1` still work; a message "Couldn't add Sam. Try again here." when `?missing=Sam` is there (Task 13 sends it), once
  per name, as text. Activity: by day, a face and the time (in the reader's own time zone, so the time is filled in by the browser), today's
  sentences from `activityLine`, hidden steps left out; pointing at or focusing a line calls `look` with that person.
- [ ] **Step 2: Run** → fail. **Step 3: Implement.** **Step 4: Run** and look. **Step 5: Commit** `feat(web): the new People and Activity`.

---

### Task 11: Tell Kitty

**Files:**
- Split `components/PlainEntry.tsx` into `components/tell/{useTellKitty,TellBox,Conversation,DraftCard}.tsx`, with its logic unchanged
- Modify: `GroupScene.tsx`, `app/d/[id]/page.tsx`, `app/plain-entry/actions.ts` (saving returns `Saved` and revalidates)
- Test: `apps/web/test/tell-kitty.test.tsx`; `draft-link.test.ts` keeps passing

**Interfaces (produces):** `useTellKitty(o: { groupId?: string; initial?: { draft: PlainDraft; draftId: string } })` with `{ turns, text, setText, busy, error, done, draft, send, startOver, … }`,
shared by the box on the left and the conversation on the right.

- [ ] **Step 1: Write the failing tests:** the box has its label, `/` hint and the whole `NOTICE`; with any turn or draft the right side is the
  conversation, not the tab, with **Close**; closing keeps the conversation until New conversation; every issue picker and note of today's card is
  there (one test per branch of `DraftCard`, ported).
- [ ] **Step 2: Run** → fail. **Step 3: Implement.** Saving an expense or payment leaves the matching note, and from another page goes to that group.
  On a phone the conversation opens under the box. **Step 4: Run**; try a sentence, a question, a payment and a reminder on the local stack (needs
  the AI service; if there's no key, say so and check the error message). **Step 5: Commit** `feat(web): Tell Kitty at the table`.

---

### Task 12: News from the others

**Files:**
- Create: `app/groups/[id]/news/route.ts`, `lib/news.ts`, `hooks/useNews.ts`; modify: `GroupScene.tsx`
- Test: `apps/web/test/{news,news-route}.test.ts`

**Interfaces (produces):**

```ts
// GET /groups/{id}/news → the newest 50 activity entries; 401 when signed out, 404 when not a member. Never a redirect.
export type News = { kind: "none" } | { kind: "quiet" } | { kind: "one"; note: Note } | { kind: "many"; message: string };
export function newsFrom(entries: ActivityDto[], seen: ReadonlySet<string>, people: ActivityPeople): News;
export const NEWS_MS = 20_000;
```

- [ ] **Step 1: Write the failing tests**

```ts
// nothing new                                  → none
// Sam paid Sipho R250                          → one: a payment moment and "Sam paid Sipho R 250,00"
// Sam added Petrol                             → one: an expense moment with its own shares and payer, "Sam added Petrol, R 800,00"
// Sam renamed the group                        → one: moment null, Activity's sentence
// three things                                 → many: "3 new things in this group"
// only mine                                    → quiet;   one of mine and one of Sam's → one, Sam's
// only steps Activity hides                    → none
// an expense deleted, or a payment deleted     → one, moment null
// an expense in a currency or shape we can't read → one, moment null, never a crash
// the route: signed out 401, no Location header
// useNews' schedule (pure part): every 20 s while visible, at once on return, not while hidden, one request at a time, a failure waits a turn
```

- [ ] **Step 2: Run** → fail.
- [ ] **Step 3: Implement.** `seen` starts from `newestActivity` at mount and grows only by what the poll returned. One thing: hold, `router.refresh()` in a
  transition, and play when the new data is in. While a form is open or a menu is up: the message only, and one refresh when it closes.
- [ ] **Step 4: Run**; with two browsers on the local stack, pay in one and watch the other; type in the form meanwhile: nothing typed changes.
  **Step 5: Commit** `feat(web): the table notices what others do`.

---

### Task 13: Your groups and New group

**Files:**
- Create: `components/groups/{GroupTile,Totals,NewGroup}.tsx`, `lib/{group-cat,make-group}.ts`; modify: `app/groups/page.tsx`, `app/groups/new/page.tsx`,
  `app/groups/actions.ts`
- Modify: `e2e/support/{group,people}.ts`, `e2e/tests/{join,split-and-settle,change-expense,sign-in}.spec.ts`
- Test: `apps/web/test/{groups,group-cat,make-group}.test.ts(x)`

**Interfaces (produces):**

```ts
export function catGroup(groups: GroupSummaryDto[]): string | null;                    // whose tile has the cat
export async function makeGroup(api: { create(): Promise<string | null>; add(name: string, key: string): Promise<string | null> }, people: { name: string; key: string }[]):
  Promise<{ error: string } | { missing: string[] }>;                                   // an error code, or who couldn't be added
```

- [ ] **Step 1: Write the failing tests**

```ts
// catGroup: owes R100 in one, R300 in another → the R300 one; owes nothing, owed R50 and R900 → R900; all square → the first;
//           two groups in ZAR and one in EUR with €5000 owed → compares only the ZAR ones; none → null
// makeGroup: create fails → { error }, nobody is added; the second of three can't be added → { missing: ["Sam"] } and the third still is;
//            create says already_exists (pressed twice, or the reply was lost) → carries on to the people; a person's key is the same on a retry
// groups page: "You owe" and "You're owed" once per currency, never added up; a group that can't be loaded has plain seats and its balance;
//              a phone gets the plain list; "No groups yet"
// new group: one of five colours is already picked; names over 40 letters and empty names aren't sent; pressing Create twice sends one
```

- [ ] **Step 2: Run** → fail.
- [ ] **Step 3: Implement.** Faces: load each group in parallel on the server inside `Suspense`, so the balances don't wait. Missing people: open
  `/groups/{id}/members?missing=<name>` (repeated). The table fills in as you type.
- [ ] **Step 4: Update the browser tests** to the new words: `createGroup`, `inviteLink` and `acceptInvite` keep their meaning; `expectBalance` becomes
  `expectStanding(page, groupId, text: RegExp)` on the region labelled "Your balance", for example `/You owe Thandi.*R 150,00/`. Each journey still
  protects what its name says.
- [ ] **Step 5: Run** web tests, typecheck and `corepack pnpm e2e` → all pass. (`live-table` and `roulette` still use their old pages here, with the
  new helpers.) **Step 6: Commit** `feat(web): the new Your groups and New group`.

---

### Task 14: Who pays?

**Files:**
- Create: `lib/slips.ts`, `components/who-pays/WhoPays.tsx`; delete `components/Roulette.tsx`; modify: `roulette/page.tsx`, `e2e/tests/roulette.spec.ts`
- Test: `apps/web/test/who-pays.test.ts(x)`

**Interfaces (produces):** `slipPlan(inIt: string[], winner: string): { turns: { id: string; at: number }[]; endsAt: number }`: milliseconds, everyone but
the winner in table order, then the winner.

- [ ] **Step 1: Write the failing tests:** the winner is the server's and is last, for 2 to 20 people; `endsAt` ≤ 3200 whatever the number; nothing moves
  before the server answers; a click or a key goes to the end; reduced motion shows the result at once; the result is announced once; same key after a
  lost reply, a new one after an answer; `chances_changed` and `member_not_in_group` behave and read as today; fewer than two people: off, "Pick at
  least two people."; Go again reloads the chances and waits; "Add the bill, paid by Sipho" goes to `?payer=`.
- [ ] **Step 2: Run** → fail. **Step 3: Implement**, keeping today's request rules. Chances are at the seats and beside the names. With more people than
  seats, the rest get their slips in the list on the right. **Step 4: Run**, update the spec's words (**Same chance**, **By what's owed**, **Deal the
  slips**), look at it on a phone. **Step 5: Commit** `feat(web): Who pays? deals slips`.

---

### Task 15: Running a bill: what it can do

**Files:**
- Create: `components/bill/useHostBill.ts`, `lib/kept.ts`; modify: `app/groups/[id]/table/actions.ts`, `table/scan-actions.ts`
- Test: `apps/web/test/{host-bill,kept}.test.ts`

**Interfaces (produces):** the app's `HostBill` (`apps/mobile/src/table/useHostBill.ts`), with `scan(file: File)` instead of `scan(from)` and `confirm()`
resolving to the server's final bill. Its work goes into a plain `hostBill(io: HostIo, initial: TableSession): HostBillCore` that the hook wraps, so it's
tested without React; `HostIo` is the list of server calls.

```ts
// actions.ts: every function returns { session, error }. New or changed:
createBill(groupId, { id, title, currency, payerMemberId }, key); findBill(groupId, sessionId);
saveCharges(groupId, sessionId, charges: { id; kind; amountMinor }[]);      // replaces saveTip
confirmTable(...)                                                          // returns the bill, no redirect
// lib/kept.ts
answeredScan(sessionId): string | null;  keepAnswer(sessionId, scanId): void;       // localStorage; silent when there's none
```

- [ ] **Step 1: Write the failing tests** against a fake `HostIo`

```ts
// a service charge stays when a tip is set, changed and removed (today's bug), and the tip's id stays the same
// nothing is created until the first photo or item; two at once create one bill; the create's reply is lost → it's found, not made again
// name, payer and currency can change before that and not after, also not while "may have been created"
// saves go one after another; an item typed while a photo fills the bill is kept, and so is the photo's
// lock waits for taps and saves on their way, and doesn't lock if one failed, nobody tapped, or the tip is behind
// "Keep mine" is remembered for that photo and asked again for the next; take the photo's items → its tip wins, else the old tip goes back
// leave(): an empty bill is cancelled; with items, or while a photo is on its way, it isn't; the photo then fails → it's cancelled after all
// a guest added by name twice (double tap, or a retry) is added once
// the bill turns out to be confirmed or cancelled elsewhere → status says so and nothing else is sent
```

- [ ] **Step 2: Run** → fail. **Step 3: Implement**, following the app's file closely; its comments say why each guard is there. **Step 4: Run** web tests
  and typecheck → pass. **Step 5: Commit** `fix(web): a tip no longer wipes a bill's other charges` and `feat(web): a bill starts with its first item`.

---

### Task 16: Running a bill: the screen

**Files:**
- Create: `components/bill/{HostBill,BillSlip,SplitPanel}.tsx`; delete `components/table/{HostTable,ReceiptScan}.tsx`
- Modify: `table/new/page.tsx` (makes the id, link and code; nothing is created), `table/[sessionId]/page.tsx`
- Test: `apps/web/test/host-bill-screen.test.tsx`

**Interfaces:** consumes `hostStage(session, { uploading, waitedMs, codeShown: true })`, `mealName`, `scanNote`, `scanQuestion`, `inBox`, `tip*` (core), Task 15.

- [ ] **Step 1: Write the failing tests** (static markup, one bill per stage): empty (drop or choose a photo, Type it in, Split it evenly → Add an
  expense, the whole `SCAN_PRIVACY_NOTE`); reading; still reading after `SLOW_SCAN_MS`; failed; items with nobody yet (Split off, the code in the middle,
  dark on white in dark mode too, "Scan this and tap what you had"); some taken; a second photo's question with Keep mine; locked (everyone's amount,
  "Who is Zane in the group?", what happens to items nobody took, **Confirm** off until every guest is matched); done; cancelled elsewhere. On a phone:
  no table, **Show the code**, orange only while nobody has joined or tapped. Each line has a take button and a pen, both named after the item.
- [ ] **Step 2: Run** → fail.
- [ ] **Step 3: Implement.** Once the bill is created, `history.replaceState` puts `/groups/{id}/table/{billId}` in the bar, so a reload finds it. The
  meal's name uses the browser's clock, so it's set after mount. **Split** opens the panel and locks; Confirm sits elsewhere and ignores presses for the
  first 400 ms, so a double click can't save an unread split; going back unlocks. Friends take seats as they join. Done: a deal of the shares (Task 6's
  player), then the cat at its bowl, then **Back to the group**. Links on the page call `leave()`.
- [ ] **Step 4: Run**; on the local stack run a whole bill with a photo, a tip, a service charge and two friends, wide and phone. **Step 5: Commit**
  `feat(web): the new bill`.

---

### Task 17: A friend's side of a bill

**Files:**
- Create: `components/bill/{JoinBill,FriendBill}.tsx`, `lib/last-figures.ts`; delete `components/table/{ClaimTable,ItemList}.tsx`
- Modify: `app/t/[sessionId]/page.tsx`, `e2e/tests/live-table.spec.ts`; create: `e2e/tests/guest-bill.spec.ts`
- Test: `apps/web/test/friend-bill.test.ts(x)`

**Interfaces (produces):** `finalFigures(session: TableSession, closed: Closed | null): { minor: number; payer: string } | null`: null means today's words.

- [ ] **Step 1: Write the failing tests:** confirmed right after the locked view we hold → "Your share is R 403,15"; something changed in between, or we never
  saw it locked → null, "Ask Thandi for your final amount."; open → share so far and how much hasn't been taken (`myShare`); locked → "The host is checking
  the split. Hang on.", tapping off, "Your share if this is confirmed"; I'm the payer; nothing to pay; cancelled, closed and a bad link keep today's words.
  Two taps on two lines at once both stay; a tap that fails comes off again with the error. Joining: the empty name isn't sent; "In this group already? Sign
  in" keeps `?next=`.
- [ ] **Step 2: Run** → fail.
- [ ] **Step 3: Implement.** §11 wants the bill's name and payer on the join page, but the ledger tells nobody anything about a bill before they've joined,
  and the server doesn't change for this. So the join page keeps today's "Join the table" and "Tap what you had and see your share. No account needed.",
  and the name and payer appear as soon as they're in.
- [ ] **Step 4: Update `live-table.spec.ts`,** and write `guest-bill.spec.ts`: Thandi makes a bill with a service charge and a tip; someone signed out opens
  its link, types "Zane", joins, takes an item; Thandi sees it live, opens the split, matches Zane by adding them, confirms; Zane's page says "Your share is"
  with the exact amount.
- [ ] **Step 5: Run** web tests, typecheck and `corepack pnpm e2e` → all pass. **Step 6: Commit** `feat(web): a friend's side of a bill`.

---

### Task 18: The front page, invites and notifications

**Files:**
- Create: `components/{front/TryIt,invite/Envelope,settings/Notifications}.tsx`; modify: `app/page.tsx`, `app/invite/[token]/page.tsx`,
  `app/settings/notifications/{page.tsx,actions.ts}`
- Test: `apps/web/test/{front,invite,notifications}.test.tsx`

- [ ] **Step 1: Write the failing tests**

```ts
// front: today's two sentences and "Sign in or create an account" with ?next= kept; tryIt(64000, 4, "ZAR") and tryIt(100, 3, "ZAR") give the
//        amounts previewSplit gives (34, 33, 33), adding up exactly; − stops at 2 and + at 10; an amount that isn't one turns Split it off; no request is made
// invite: "You're invited to", the group's name, the spot's name; used or expired → the closed envelope with today's message and no Join button;
//        a 60-letter group name fits the letter (class), and the letter's clip ends at the envelope's bottom edge
// notifications: one switch saves only that one (saveNotification(field, on, key): Promise<Saved>), shown at once and put back with a message when it
//        fails; two switched quickly both stay; Email is off with today's words until the address is verified; the bell rings once, only after one is
//        switched on and saved
```

- [ ] **Step 2: Run** → fail. **Step 3: Implement** to the mockup. Someone signed out still goes to the front page and back to the invite, as today.
- [ ] **Step 4: Run**; open all three, light and dark, phone and wide, and an invite twice. **Step 5: Commit** one `feat(web): …` per page.

---

### Task 19: The whole thing, checked

**Files:**
- Modify: `e2e/playwright.config.ts` (a second project, `wide`: Desktop Chrome, 1440×900, only `tests/wide/`)
- Create: `e2e/tests/wide/table.spec.ts`, `e2e/tests/wide/keyboard.spec.ts`
- Delete: `components/ErrorBanner.tsx` and anything else nothing uses any more (`GroupNav` stays for Wrapped)

- [ ] **Step 1: Write the browser tests**

```ts
// table.spec: clicking Sipho's seat opens the menu; "Sipho has paid me" → "All square", and Paid lists it; the colour picked in the drop-down is
//             there after a reload and on Sipho's screen; a group with 12 people with 40-letter names at 1024 px: no two seats overlap and nothing is
//             wider than the screen; Sipho pays in another browser → a message here within 25 s, without a reload, with an unsaved form untouched
// keyboard.spec: with keys only: N, add an expense, save; G, change group; a seat's menu and "Remind"; Settle up and Mark as paid; Esc closes
```

- [ ] **Step 2: Run everything:** `dotnet test services/ledger`, `corepack pnpm -r typecheck`, `corepack pnpm -r test`, `corepack pnpm --filter web build`,
  `corepack pnpm e2e` → all pass. Fix what doesn't, each with its own test.
- [ ] **Step 3: Look at every page** beside the mockup, in light and dark, at 390, 860, 861, 1280 and 2560 px: Task 3 to 18's pages, plus one currency and two,
  one person and twelve, square and empty, loading and error. Once with reduced motion, once at 200% browser zoom.
- [ ] **Step 4: Open the old links:** a group, `/settle`, an invite, `/t/…?g=`, `/d/…`, a notification's link, `?payer=`. Compare Wrapped with Task 3's screenshots.
- [ ] **Step 5: Check the branch is clean:** `git status`, no `next-env.d.ts`, no leftover `TODO`, no new dependency in any `package.json`.
- [ ] **Step 6: Commit** `test(web): browser tests for the table`. Have the whole branch reviewed (superpowers:requesting-code-review), fix what's real, then give
  the owner a running copy to try, and ask before pushing, opening the pull request or merging.
