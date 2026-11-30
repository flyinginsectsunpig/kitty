import * as Network from "expo-network";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, AppState } from "react-native";
import { useAuth } from "../auth/AuthProvider";
import { useLedger } from "../ledger";
import { clearUserCache } from "./cache";
import { enqueue as enqueueItem, listQueue, type QueueItem } from "./queue";
import { discard as discardItem, syncQueue } from "./sync";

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
};

const OfflineContext = createContext<OfflineValue | null>(null);

/**
 * Phase 6a: knows whether the phone is online, holds the signed-in user's queue of expenses saved offline, and syncs
 * it on start, when the connection comes back and when the app returns to the foreground.
 */
export function OfflineProvider({ children }: { children: ReactNode }) {
  const { userKey, signOut, beforeSignOut } = useAuth();
  const ledger = useLedger();
  const [online, setOnline] = useState(true);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [version, setVersion] = useState(0);
  const live = useRef(true);

  const refresh = useCallback(async () => {
    const items = userKey ? await listQueue(userKey) : [];
    if (live.current) setQueue(items);
  }, [userKey]);

  const syncNow = useCallback(async () => {
    if (!userKey) return;
    setSyncing(true);
    try {
      const result = await syncQueue(userKey, ledger);
      if (result.sent > 0 && live.current) setVersion((v) => v + 1);
    } catch (e) {
      console.warn("offline sync: storage failed; trying again on the next trigger", e); // never an unhandled crash
    } finally {
      if (live.current) setSyncing(false);
      await refresh().catch((e) => console.warn("offline sync: couldn't read the queue", e));
    }
  }, [userKey, ledger, refresh]);

  useEffect(() => {
    live.current = true;
    void refresh().then(syncNow);
    Network.getNetworkStateAsync()
      .then((s) => live.current && setOnline(s.isConnected !== false && s.isInternetReachable !== false))
      .catch(() => {});
    const network = Network.addNetworkStateListener((s) => {
      const up = s.isConnected !== false && s.isInternetReachable !== false;
      setOnline(up);
      if (up) void syncNow();
    });
    const foreground = AppState.addEventListener("change", (s) => s === "active" && void syncNow());
    return () => {
      live.current = false;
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

  const value = useMemo<OfflineValue>(() => ({
    userKey, online, queue, syncing, version, enqueue, discard, syncNow, signOutSafely,
    pendingFor: (groupId) => queue.filter((i) => i.groupId === groupId),
  }), [userKey, online, queue, syncing, version, enqueue, discard, syncNow, signOutSafely]);
  return <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>;
}

export function useOffline(): OfflineValue {
  const value = useContext(OfflineContext);
  if (!value) throw new Error("useOffline must be used inside OfflineProvider.");
  return value;
}
