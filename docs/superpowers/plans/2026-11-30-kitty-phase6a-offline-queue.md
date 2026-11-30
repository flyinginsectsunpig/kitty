# Kitty Phase 6a: Offline Add-Expense Queue Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the Android app, an expense added with no connection is queued on the phone and synced later. Groups,
group details and the group page also work offline from a cached copy, even after a cold start.

**Architecture:**
- A small `src/offline/` module holds everything new:
  - an AsyncStorage store keyed per user;
  - a read cache;
  - the queue;
  - a sync engine with a lock;
  - an `OfflineProvider` that knows if the phone is online and triggers syncs.
- Screens load through a cached variant of `useLoad`.
- The new-expense screen queues instead of failing when the save fails on the network.

**Tech Stack:** Expo / React Native, expo-router, `@react-native-async-storage/async-storage` (new; approved),
`expo-network` (already present), Jest + `@testing-library/react-native`, `@kitty/api-client`.

**Spec:** `docs/superpowers/specs/2026-11-30-kitty-phase6a-offline-queue-design.md`

## Global Constraints

- New dependency: `@react-native-async-storage/async-storage` only, at the version `npx expo install` picks for the
  app's Expo SDK. Jest uses its official mock (`@react-native-async-storage/async-storage/jest/async-storage-mock`).
- Every storage key is scoped to the signed-in user: `kitty:<userKey>:cache:<name>` and `kitty:<userKey>:queue`.
  `userKey` is the Keycloak `sub`, read from the stored tokens without the network.
- Queued expenses are **never** added to balances, spending or the activity feed.
- Queue items keep the expense `id` and `Idempotency-Key` from their first save, for every replay.
- Sync classification (from the spec):
  - **2xx** removes the item;
  - **409 with `code` `already_exists`** removes it (it landed);
  - **any other 4xx** marks it `failed` with the problem message;
  - **a network error or 5xx** leaves it `waiting` and stops the pass.
- One sync at a time, app-wide.
- An item leaves the queue only on 2xx/409 or Discard.
- Offline copy line: **"Offline · last updated HH:MM"** (local time, 24h). The disabled-action line is
  **"Needs a connection"**. The queued-save notice is **"Saved. It'll sync when you're back online."**
- Corrupt or unreadable storage counts as empty (logged), never as a crash.
- Tests: `pnpm --filter mobile test`, plus `pnpm -r typecheck` and `pnpm --filter mobile export`. No test depends on
  real timers or the real network.

## Review Focus

1. **Two sync triggers at once** (network back plus app foregrounded) send the same item twice, in parallel. Expect
   the lock to make the second trigger wait or no-op. Test in Task 2.
2. **The app killed after the server accepted an item but before it was removed from the queue.** Expect the next
   sync to replay with the same key and get 2xx (idempotent replay) or, after 24 hours, 409 `already_exists`; either
   way the item is removed and no duplicate is created. Test in Task 2.
3. **Another account on the same phone.** Expect neither its cache nor its queue to be visible or sent. Test in
   Tasks 1 and 3.
4. **A cached group the person has since left** (online load returns 404). Expect the cache entry for that group to be
   deleted and "not found" shown, never the stale copy. Test in Task 4.
5. **Corrupt storage** (for example truncated JSON after a crash). Expect it treated as empty, with no crash on start.
   Test in Task 1.

---

### Task 1: Per-user storage, read cache and queue store

**Files:**
- Create: `apps/mobile/src/offline/storage.ts`, `apps/mobile/src/offline/cache.ts`, `apps/mobile/src/offline/queue.ts`
- Modify: `apps/mobile/package.json` (dependency), `apps/mobile/test/setup.ts` (AsyncStorage mock), `pnpm-lock.yaml`
- Test: `apps/mobile/test/offline-store.test.ts`

**Interfaces (produced):**
- `cache.ts`:
  - `type Cached<T> = { data: T; savedAt: number }`;
  - `readCache<T>(user: string, name: string): Promise<Cached<T> | null>`;
  - `writeCache<T>(user, name, data: T): Promise<void>`;
  - `dropCache(user, name): Promise<void>`;
  - `clearUserCache(user): Promise<void>`.
- `queue.ts`:
  - `type QueueItem = { id: string; groupId: string; groupName: string; idempotencyKey: string; body: ExpenseWriteDto; createdAt: number; state: "waiting" | "failed"; lastError?: string }`;
  - `listQueue(user): Promise<QueueItem[]>` (oldest first);
  - `enqueue(user, item: Omit<QueueItem, "createdAt" | "state">): Promise<void>`, where re-enqueueing the same `id` is
    a no-op;
  - `removeItem(user, id)`;
  - `markFailed(user, id, message)`;
  - all writes serialised through one in-process promise chain.

- [ ] **Step 1: Write failing tests:**
  - `cache: write then read returns the data and savedAt`;
  - `cache: another user reads null`;
  - `cache: clearUserCache removes only that user's entries`;
  - `queue: enqueue keeps order and id/key`;
  - `queue: enqueue twice with the same id stores one item`;
  - `queue: markFailed sets state and lastError`;
  - `queue: users are separate`;
  - `storage: corrupt JSON reads as empty` (write `"{bad"` under the key directly, expect `[]` or `null`, no throw).
- [ ] **Step 2: Run them:** `pnpm --filter mobile test -- offline-store`. Expected: FAIL (the modules are missing).
- [ ] **Step 3: Implement.** Install the package with `pnpm --filter mobile exec npx expo install @react-native-async-storage/async-storage`
  and add the Jest mock to `test/setup.ts`.
- [ ] **Step 4: Run the tests.** Expected: pass. Also run `pnpm -r typecheck`.
- [ ] **Step 5: Commit.** `feat(mobile): per-user offline cache and expense queue store`

### Task 2: The sync engine

**Files:**
- Create: `apps/mobile/src/offline/sync.ts`
- Test: `apps/mobile/test/offline-sync.test.ts`

**Interfaces:**
- Consumes: Task 1's queue functions.
- Produces:
  - `syncQueue(user: string, ledger: LedgerClient): Promise<{ sent: number; failed: number; stoppedOnNetwork: boolean }>`;
  - `discard(user, id): Promise<void>`, which waits for a sync in flight, then removes the item;
  - one module-level lock shared by both.

- [ ] **Step 1: Write failing tests** using a fake ledger (`test/support/fake-ledger.ts` style) whose responses are
  scripted per call:
  - `2xx removes the item and sends its Idempotency-Key and id unchanged`;
  - `409 already_exists removes the item`;
  - `another 4xx marks it failed with the problem message and the pass continues`;
  - `5xx keeps it waiting and stops the pass`;
  - `a thrown fetch keeps it waiting and stops`;
  - `items go oldest first`;
  - `two syncQueue calls at once send each item once` (Review Focus 1);
  - `a replay after a crash-before-remove is removed on 2xx or 409, never sent with a new key` (Review Focus 2);
  - `discard during a sync waits, then removes`.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: pass.
- [ ] **Step 5: Commit.** `feat(mobile): sync queued expenses safely, one pass at a time`

### Task 3: Who's signed in offline, the OfflineProvider, and sign-out

**Files:**
- Create: `apps/mobile/src/offline/OfflineProvider.tsx`
- Modify:
  - `apps/mobile/src/auth/AuthProvider.tsx`: expose `userKey: string | null`, the `sub` decoded from the stored access
    token's payload (no verification, no network), set on load and sign-in, null when signed out;
  - the app root, where `LedgerProvider` is mounted, to add `OfflineProvider` inside it.
- Test: `apps/mobile/test/offline-provider.test.tsx`

**Interfaces:**
- Produces `useOffline(): { online: boolean; queue: QueueItem[]; syncing: boolean; enqueue(item): Promise<void>; discard(id): Promise<void>; syncNow(): Promise<void>; pendingFor(groupId): QueueItem[] }`.
- Triggers for `syncNow`:
  - mount;
  - `expo-network` reports internet reachable;
  - `AppState` becomes active.
- After a pass that sent anything, it bumps a `version` that screens use to reload.
- Registers a `beforeSignOut` hook: if the queue isn't empty, ask with a confirm dialog ("N expenses haven't synced
  yet") and continue only on "Sign out anyway". Then it clears the user's cache; the queue is kept.

- [ ] **Step 1: Write failing tests:**
  - `syncs on mount and when the network comes back` (mock `expo-network`'s listener);
  - `the queue shown is only the signed-in user's` (Review Focus 3);
  - `sign-out with a waiting item warns, and "Sign out anyway" keeps the queue but clears the cache`;
  - `userKey comes from the stored token with the network down`.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: pass, plus the whole mobile
  suite (the root provider change must not break existing tests).
- [ ] **Step 5: Commit.** `feat(mobile): offline provider that syncs when the phone is back online`

### Task 4: Screens load from the cache when offline

**Files:**
- Create: `apps/mobile/src/hooks/useCachedLoad.ts`, `apps/mobile/src/components/OfflineNote.tsx`
- Modify:
  - `src/app/(app)/groups/[id]/_layout.tsx` (cache `group:<id>` for group plus `/me`);
  - the groups list screen (cache `groups`);
  - `src/app/(app)/groups/[id]/index.tsx` (cache `group-home:<id>`).
- Test: `apps/mobile/test/offline-cache-screens.test.tsx`

**Interfaces:**
- `useCachedLoad<T>(name: string, load, deps): Loaded<T> & { offlineSince: number | null }`. It behaves as `useLoad`,
  plus:
  - **success:** write the cache, `offlineSince = null`;
  - **a thrown request (network) with a cached copy:** data = the copy, `error = null`, `offlineSince = savedAt`;
  - **404:** drop that cache entry, `notFound` as today (Review Focus 4);
  - **reload when `useOffline().version` changes.**
- `<OfflineNote since={number} />` renders "Offline · last updated HH:MM".

- [ ] **Step 1: Write failing tests** (a fake ledger that can go "down", meaning fetch throws):
  - `group page online then offline shows the cached balances with "Offline · last updated"`;
  - `cold start offline with a cache shows the groups list and the group`;
  - `offline without a cache shows today's network error`;
  - `a 404 online deletes the cached group and shows not found`.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: pass, plus the whole suite.
- [ ] **Step 5: Commit.** `feat(mobile): groups and the group page open offline from the last copy`

### Task 5: Saving offline queues the expense

**Files:**
- Modify: `src/app/(app)/groups/[id]/expenses/new.tsx`, and `src/components/ExpenseForm.tsx` only if the `save` result
  type needs a "queued" outcome.
- Test: extend `apps/mobile/test/expense-form.test.tsx`, or create `test/offline-save.test.tsx`.

**Interfaces:**
- Consumes `useOffline().enqueue`.
- `save(body, key)` in `new.tsx`:
  - if `!online`, or the request throws (network), `enqueue({ id: body.id, groupId, groupName, idempotencyKey: key, body })`,
    then show the notice and close the form like a successful save;
  - an HTTP 4xx/5xx response shows in the form as today.
- Recurring saves ("Repeat") stay online-only: offline, the Repeat option shows "Needs a connection".

- [ ] **Step 1: Write failing tests:**
  - `offline save queues the expense with its id and key and shows "Saved. It'll sync when you're back online."`;
  - `a network failure mid-save queues it too`;
  - `a 400 from the ledger shows in the form and queues nothing`;
  - `offline, a repeating expense can't be saved and says Needs a connection`.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: pass.
- [ ] **Step 5: Commit.** `feat(mobile): an expense saved offline is queued, not lost`

### Task 6: "Waiting to sync" sections, Discard, and what needs a connection

**Files:**
- Create: `apps/mobile/src/components/WaitingToSync.tsx`
- Modify: the group page (`index.tsx`) and the groups list, and the offline-disabled actions on the group page and
  its sub-screens (settle, members, table, recurring, edit or delete an expense, Ask Kitty, plain entry).
- Test: `apps/mobile/test/waiting-to-sync.test.tsx`

**Interfaces:**
- `<WaitingToSync items={QueueItem[]} showGroup={boolean} />` lists the description, amount (`formatMoney`), date,
  and "Waiting" or "Couldn't sync: <lastError>", with Discard behind a confirm.
- The group page shows `pendingFor(groupId)` in its own section, never inside Balances. The groups list shows all
  items (`showGroup`) plus a count.
- Offline, buttons for server-only actions are disabled with "Needs a connection". "Add an expense" stays enabled.

- [ ] **Step 1: Write failing tests:**
  - `the group page lists a waiting item outside Balances, and balances are unchanged`;
  - `a failed item shows its reason and Discard removes it`;
  - `the groups list shows items for a group that now 404s, with Discard`;
  - `offline, Settle up is disabled with Needs a connection while Add an expense works`.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: pass, plus the whole suite,
  `pnpm -r typecheck` and `pnpm --filter mobile export`.
- [ ] **Step 5: Commit.** `feat(mobile): see and discard expenses waiting to sync; offline actions say so`

### Task 7: Docs and the native build

**Files:** Modify `apps/mobile/README.md` (offline behaviour; that a native rebuild is needed for AsyncStorage).

- [ ] **Step 1:** Update the README. Run the full mobile suite, typecheck and export. Expected: green.
- [ ] **Step 2:** Push and open a PR. The `android.yml` workflow (native APK build) is the proof that the new native
  module links. Expected: green. If it fails on autolinking, fix it in this task (for example a prebuild or gradle
  sync step) and record a ruling.
- [ ] **Step 3 (optional, the owner's emulator):** if the owner wants, a manual check on the emulator:
  1. turn on airplane mode;
  2. kill and reopen the app;
  3. open the group;
  4. add an expense;
  5. turn airplane mode off;
  6. watch it sync.

  Record what was checked.
