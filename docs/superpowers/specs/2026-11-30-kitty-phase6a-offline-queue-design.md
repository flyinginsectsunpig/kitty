# Kitty Phase 6a: offline add-expense queue (design)

Approved by the owner on 2026-11-30, with AsyncStorage as the new dependency. The order of Phase 6 was agreed in
conversation: offline queue, roulette, onboarding, Wrapped (as an any-time recap), then README and video.
Parent: `2026-11-15-kitty-design.md` §2 Non-goals ("Phase 6 adds an offline **add-expense** queue on mobile ('saved,
will sync'). Edits and deletes stay online-only to avoid sync conflicts.") and §9 ("Fun + polish").

## Why

Kitty's people are mobile-first in South Africa, where patchy data and load-shedding are everyday. Today, adding an
expense on the phone with no connection simply fails: the person has to remember it and type it again later. The API
was made ready for this from day one. Expense ids and `Idempotency-Key`s are created on the phone, so the same save can
be sent again safely.

## Goals

- **Saving never fails just because there's no connection.** When the phone is offline, or the save fails on the
  network, the expense goes into an on-device queue. The person sees **"Saved. It'll sync when you're back online."**,
  and the form closes as it does after a normal save.
- **The queue survives** the app being closed, killed or restarted, and the phone rebooting.
- **It syncs by itself**, oldest first:
  - when the connection comes back (`expo-network`);
  - when the app returns to the foreground (`AppState`);
  - when the app starts;
  - when the person pulls to refresh the group page.
- **Replays are safe:** each queued item keeps the expense id and `Idempotency-Key` it was first saved with, so a retry
  (or two syncs racing) can never create a second expense.
- **Honest money:**
  - Queued expenses are **not** added to balances, the spending view or the activity feed; those only show what the
    ledger has accepted.
  - The group page has its own **"Waiting to sync"** section listing them: description, amount, date, and "waiting" or
    "couldn't sync".
- **Failures the person can act on:**
  - If the ledger **rejects** an item when it syncs (a 4xx such as a removed member, a validation error, or a group the
    person has left), it stays in the list marked **"Couldn't sync"** with the ledger's reason, and offers **Discard**.
  - A **network** failure or a 5xx during sync leaves the item waiting, and it's retried later. Nothing is dropped
    silently.
- **Per signed-in user:** the queue belongs to the account that created it. Signing out of an account that still has
  queued items warns first ("N expenses haven't synced yet"). Another account on the same phone never sends them.

- **Works from a cold start offline** (owner's decision, 2026-11-30). If the app is opened with no connection (after
  load-shedding, or after Android killed it), the person can still reach their groups and add an expense:
  - **A read cache on the phone, per user:**
    - the groups list;
    - each group's details (name, base currency, members);
    - `/me`;
    - the group page's last response (balances, first expenses page, open tables, recurring).

    Each entry is written whenever the app loads it online and holds only what the ledger sent.
  - **When a load fails on the network and a cached copy exists,** the screen shows the copy with a clear
    **"Offline · last updated 14:32"** line, instead of an error.
    - Balances shown that way are the last ones the server sent, labelled as such, never recalculated on the phone.
    - Without a cached copy, the existing error shows.
  - **Offline, only "Add an expense" works** (it queues). Everything else that needs the server (settle up, edit,
    delete, members, the table, recurring, Ask Kitty) is visibly unavailable with "Needs a connection", not a failing
    request.
  - **Sign-in needs no change:** the session is restored from the secure store without the network, and a token refresh
    that fails for lack of signal keeps the session (`auth/tokens.ts`). Only Keycloak refusing the refresh signs out.
  - **Signing out deletes that user's cache** (the queue keeps its own rule above).

## Non-goals

- Offline edits and deletes (parent decision: online only, to avoid sync conflicts).
- Offline recurring schedules, plain-language entry, receipt scans, the live table, settle-ups, and creating groups or
  invites.
- The web app (the parent says mobile).
- Background sync while the app is closed (no background tasks). It syncs the next time the app is open.
- Showing queued expenses in balances "optimistically".

## Anti-goals

- **A balance that's wrong** (the parent's first anti-goal): never mixing unsynced expenses into balances.
- **A duplicate expense** from a replay or a sync race.
- **Silent loss:** an item disappears only when the ledger accepted it (2xx) or the person chose Discard.

## Approaches considered

1. **AsyncStorage, `@react-native-async-storage/async-storage` (chosen).** The standard Expo-supported key-value
   store. The queue is a short JSON list, usually 0–3 items. It's simple, well known and easy to test.
2. **`expo-sqlite`.** Transactions and queries; more machinery than a short list needs.
3. **A JSON file via `expo-file-system`.** About equivalent to option 1, with more code written by hand.

All three are native modules, so the **Android app needs a fresh build**. The README's build steps cover that.

## Decided

- **Storage:** AsyncStorage for both the queue and the read cache, under keys scoped to the signed-in user (from the access token's `sub`, or the `/me` id
  the app already has), holding one JSON array of queue items:
  `{ id, groupId, groupName, idempotencyKey, body: ExpenseWriteDto, createdAt, state: "waiting" | "failed", lastError? }`.
  The design doesn't depend on the exact field names; the builder settles them.
- **When to queue rather than fail:** in the new-expense screen only. Queue if `expo-network` reports no internet
  before the save, or if the save fails on the network: no HTTP response, fetch throwing, a timeout, or the token
  refresh failing because the phone is offline.
  - An HTTP **4xx** response while online is shown as today, in the form, not queued.
  - A **5xx** while online is also shown as today, since the person is right there and can retry.
- **Sync engine:** one process-wide sync at a time (a lock), items in `createdAt` order.
  - 2xx removes the item.
  - 4xx marks it `failed`, with the ledger's problem message as `lastError`.
  - A network error or 5xx leaves it `waiting` and stops this pass, retrying on the next trigger.
  - After a pass that sent anything, the open group page reloads.
- **Where it shows:**
  - the "Waiting to sync" section on that group's page, which only appears when the group has queued items;
  - a short notice after saving offline;
  - a count on the groups list if any are waiting.
  - Wording is the builder's, in the app's existing tone.
- **Sign-out warning** when the user's queue is non-empty, with "Sign out anyway" keeping the queue for that account.
- **Tests:**
  - The cache: written on an online load; read on a network failure with the "last updated" time; no copy → the
    existing error; never shown for another user; deleted on sign-out.
  - Offline, the actions that need the server are disabled.
  - Jest unit tests for the queue store and the sync engine, with AsyncStorage's official Jest mock and a fake
    ledger client. They cover: 2xx removes, 4xx marks failed, network/5xx keeps and stops, replay keeps the key,
    one sync at a time, per-user separation.
  - Component tests: an offline save shows the notice and the item; the group page lists waiting and failed items
    with Discard.

## Settled after the builder check

These are my calls; the owner can overrule any of them.

- **A replay answered `409 already_exists` counts as synced** and is removed.
  - Why: the ledger keeps idempotency records for only 24 hours (`IdempotencyCleanup.cs`). An item whose first save
    landed but lost its response, then synced more than 24 hours later, gets a 409 for the phone-made expense id.
  - That means the expense is in the ledger. Marking it failed would invite re-entering it: the duplicate this design
    exists to prevent.
  - Every other 4xx marks the item failed.
- **Discard works on waiting items too**, not just failed ones, so a mistake made offline can be dropped. If the
  item is being sent at that moment, Discard waits for the sync lock first, so it can't race a save that's landing.
- **The groups list shows every queued item** in its own "Waiting to sync" section, with Discard. This covers failed
  items for a group the person has left or can no longer open (404), which would otherwise be stuck behind a group page
  that won't load. The group page's own section stays as designed.

## Left to the builder

- Exact copy, icons and layout, within the app's existing components and style.
- How "offline" is decided: `Network.getNetworkStateAsync()` plus treating fetch failures as offline, and whether to
  retry with a short backoff inside one pass.
- Whether the groups-list count is a badge or a line.
- Whether an emulator or device check is done manually. If so, record what was checked.
