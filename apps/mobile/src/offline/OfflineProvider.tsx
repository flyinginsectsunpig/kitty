import type { LedgerClient } from "@kitty/api-client";
import { planResources, type PlanResourceDetail } from "@kitty/core";
import { randomUUID } from "expo-crypto";
import * as Network from "expo-network";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, AppState } from "react-native";
import { useAuth } from "../auth/AuthProvider";
import { useLedger } from "../ledger";
import { tickMoments } from "../plans/PlanMoments";
import { clearUserCache } from "./cache";
import { createListTicks, listKey, type QueuedTick, type TickDrop, type TickInput, type TickTransport } from "./listTicks";
import { enqueue as enqueueItem, listQueue, type QueueItem } from "./queue";
import { keysWithPrefix, readJson, removeKeys, userPrefix, writeJson } from "./storage";
import { discard as discardItem, syncQueue } from "./sync";

// One for the app, so every tick and replay shares its storage queue and its one-replay-at-a-time rule.
const listTicks = createListTicks({ storage: { userPrefix, readJson, writeJson, removeKeys, keysWithPrefix }, uuid: () => randomUUID() });

const tickTransport = (ledger: LedgerClient): TickTransport => ({
  get: (groupId, planId) => planResources(ledger, groupId, randomUUID).get(planId),
  tick: (groupId, planId, itemId, body) => planResources(ledger, groupId, randomUUID).tickItem(planId, itemId, body).send(),
});

const DROPPED: Record<TickDrop["reason"], string> = {
  conflict: "Someone changed this list before your ticks synced. Check them again.",
  gone: "An item you ticked was taken off the list before your tick synced.",
  refused: "Kitty couldn't save one of your ticks. Check the list and try again.",
};

/** One account's list state: its waiting ticks, the copies and notes its syncs left. */
type ListState = { user: string | null; ticks: QueuedTick[]; copies: Record<string, PlanResourceDetail | null>; notes: Record<string, string> };
const NO_LISTS: ListState = { user: null, ticks: [], copies: {}, notes: {} };
/** One account's queued expenses, as its last refresh read them. */
type QueueState = { user: string | null; items: QueueItem[] };
const NO_QUEUE: QueueState = { user: null, items: [] };

type OfflineValue = {
  /** The signed-in user's key for offline data (null when signed out: then nothing is cached or queued). */
  userKey: string | null;
  /** What the phone last reported about its connection. */
  online: boolean;
  /** This user's queued expenses, oldest first. */
  queue: QueueItem[];
  syncing: boolean;
  /** Goes up after a sync sent something: screens reload when it changes. */
  version: number;
  enqueue(item: Omit<QueueItem, "createdAt" | "state">): Promise<void>;
  discard(id: string): Promise<void>;
  syncNow(): Promise<void>;
  pendingFor(groupId: string): QueueItem[];
  /** Sign out, first asking when expenses are still waiting to sync (they stay for this account). */
  signOutSafely(): Promise<void>;
  /** This user's list ticks waiting for the ledger, oldest first (phase 4). */
  ticks: QueuedTick[];
  /** Saves a tick on the phone, then sends it straight away when online (otherwise on the next sync). */
  tickItem(input: TickInput): Promise<void>;
  /** The newest copy of each list a sync read or changed, by listKey; null once this user can no longer see it. */
  listCopies: Record<string, PlanResourceDetail | null>;
  /** Why the last sync let a list's ticks go, by listKey. */
  listNotes: Record<string, string>;
  dismissListNote(key: string): void;
  /** Forgets a list this user can no longer see: its waiting ticks and its cached copy. */
  forgetList(groupId: string, planId: string): Promise<void>;
};

const OfflineContext = createContext<OfflineValue | null>(null);

/**
 * Phase 6a: knows whether the phone is online, holds the signed-in user's queue of expenses saved offline, and syncs
 * it on start, when the connection comes back and when the app returns to the foreground. Phase 4 adds list ticks,
 * replayed after the expenses on the same triggers.
 */
export function OfflineProvider({ children }: { children: ReactNode }) {
  const { userKey, signOut, beforeSignOut } = useAuth();
  const ledger = useLedger();
  const [online, setOnline] = useState(true);
  const [queueState, setQueueState] = useState<QueueState>(NO_QUEUE);
  const [syncing, setSyncing] = useState(false);
  const [version, setVersion] = useState(0);
  const [listState, setListState] = useState<ListState>(NO_LISTS);
  const live = useRef(true);
  // Who's signed in now: a replay for anyone else stops before its next request.
  const signedIn = useRef(userKey);
  useEffect(() => {
    signedIn.current = userKey;
  }, [userKey]);
  // Queue and list state are kept with their account and shown only to that account, from the first render after a switch.
  const queue = queueState.user === userKey ? queueState.items : NO_QUEUE.items;
  const mine = listState.user === userKey ? listState : NO_LISTS;
  const updateLists = useCallback((user: string, change: (was: ListState) => Partial<ListState>) => {
    if (signedIn.current !== user) return; // a slow answer for the last account
    setListState((was) => {
      const base = was.user === user ? was : { ...NO_LISTS, user };
      return { ...base, ...change(base) };
    });
  }, []);

  const refresh = useCallback(async () => {
    const user = userKey;
    const items = user ? await listQueue(user) : [];
    const waiting = user ? await listTicks.pending(user) : [];
    if (!live.current || signedIn.current !== user) return; // read for the last account: never shown to this one
    setQueueState({ user, items });
    if (user) updateLists(user, () => ({ ticks: waiting }));
  }, [userKey, updateLists]);

  /** Replays this user's list ticks. Never throws. */
  const syncLists = useCallback(async () => {
    if (!userKey) return;
    const user = userKey;
    try {
      const result = await listTicks.replay(user, tickTransport(ledger), () => signedIn.current === user);
      if (!live.current) return;
      // Only ticks the ledger applied, for the account still signed in, strike on the open list (once each).
      if (signedIn.current === user) {
        for (const t of result.confirmed) tickMoments.confirm({ user, groupId: t.groupId, planId: t.planId, itemId: t.itemId, operationId: t.id, ticked: t.ticked });
      }
      const copies: Record<string, PlanResourceDetail | null> = { ...result.lists };
      for (const r of result.revoked) copies[listKey(r.groupId, r.planId)] = null;
      const notes: Record<string, string> = {};
      for (const d of result.dropped) notes[listKey(d.groupId, d.planId)] = DROPPED[d.reason];
      if (Object.keys(copies).length || Object.keys(notes).length) {
        updateLists(user, (was) => ({ copies: { ...was.copies, ...copies }, notes: { ...was.notes, ...notes } }));
      }
    } catch (e) {
      console.warn("list sync: storage failed; trying again on the next trigger", e);
    } finally {
      await refresh().catch((e) => console.warn("list sync: couldn't read the ticks", e));
    }
  }, [userKey, ledger, refresh, updateLists]);

  const syncNow = useCallback(async () => {
    if (!userKey) return;
    setSyncing(true);
    try {
      const result = await syncQueue(userKey, ledger);
      if (result.sent > 0 && live.current) setVersion((v) => v + 1);
    } catch (e) {
      console.warn("offline sync: storage failed; trying again on the next trigger", e); // never an unhandled crash
    } finally {
      await syncLists();
      if (live.current) setSyncing(false);
      await refresh().catch((e) => console.warn("offline sync: couldn't read the queue", e));
    }
  }, [userKey, ledger, refresh, syncLists]);

  useEffect(() => {
    live.current = true;
    void refresh().then(syncNow);
    let ignoreInitial = false; // a change since is newer than the answer to this first question
    Network.getNetworkStateAsync()
      .then((s) => live.current && !ignoreInitial && setOnline(s.isConnected !== false && s.isInternetReachable !== false))
      .catch(() => {});
    const network = Network.addNetworkStateListener((s) => {
      ignoreInitial = true;
      const up = s.isConnected !== false && s.isInternetReachable !== false;
      setOnline(up);
      if (up) void syncNow();
    });
    const foreground = AppState.addEventListener("change", (s) => s === "active" && void syncNow());
    return () => {
      live.current = false;
      ignoreInitial = true; // A replacement subscription sets live.current back to true.
      network.remove();
      foreground.remove();
    };
  }, [refresh, syncNow]);

  // Signing out forgets this user's cached copies (the queue keeps its own rule).
  useEffect(() => (userKey ? beforeSignOut(() => clearUserCache(userKey)) : undefined), [userKey, beforeSignOut]);

  const enqueue = useCallback(async (item: Omit<QueueItem, "createdAt" | "state">) => {
    if (!userKey) throw new Error("No one is signed in.");
    await enqueueItem(userKey, item);
    await refresh();
  }, [userKey, refresh]);

  const discard = useCallback(async (id: string) => {
    if (!userKey) return;
    await discardItem(userKey, id);
    await refresh();
  }, [userKey, refresh]);

  const signOutSafely = useCallback(async () => {
    const waiting = userKey ? (await listQueue(userKey)).length : 0;
    if (waiting === 0) return signOut();
    Alert.alert(
      waiting === 1 ? "1 expense hasn't synced yet" : `${waiting} expenses haven't synced yet`,
      "They stay on this phone and sync the next time you sign in to this account.",
      [{ text: "Cancel", style: "cancel" }, { text: "Sign out anyway", style: "destructive", onPress: () => void signOut() }],
    );
  }, [userKey, signOut]);

  const tickItem = useCallback(async (input: TickInput) => {
    if (!userKey) throw new Error("No one is signed in.");
    await listTicks.tick(userKey, input);
    await refresh();
    if (online) void syncLists(); // offline: it waits for the connection to come back
  }, [userKey, refresh, online, syncLists]);

  const forgetList = useCallback(async (groupId: string, planId: string) => {
    if (!userKey) return;
    await listTicks.purge(userKey, groupId, planId);
    await refresh();
  }, [userKey, refresh]);

  const dismissListNote = useCallback((key: string) => {
    if (!userKey) return;
    updateLists(userKey, (was) => {
      const notes = { ...was.notes };
      delete notes[key];
      return { notes };
    });
  }, [userKey, updateLists]);

  const value = useMemo<OfflineValue>(() => ({
    userKey, online, queue, syncing, version, enqueue, discard, syncNow, signOutSafely,
    pendingFor: (groupId) => queue.filter((i) => i.groupId === groupId),
    ticks: mine.ticks, tickItem, listCopies: mine.copies, listNotes: mine.notes, dismissListNote, forgetList,
  }), [userKey, online, queue, syncing, version, enqueue, discard, syncNow, signOutSafely, mine, tickItem, dismissListNote, forgetList]);
  return <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>;
}

export function useOffline(): OfflineValue {
  const value = useContext(OfflineContext);
  if (!value) throw new Error("useOffline must be used inside OfflineProvider.");
  return value;
}
