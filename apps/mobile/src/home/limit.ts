import AsyncStorage from "@react-native-async-storage/async-storage";
import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import type { Amount } from "@kitty/core";
import { useOffline } from "../offline/OfflineProvider";

/**
 * "I don't want to owe more than R1,000": a personal setting kept on this phone, per signed-in user, so another account
 * on the same phone starts without one. The coin ignores a limit in a currency that's no longer the main one.
 */
const key = (userKey: string) => `kitty.owingLimit.${userKey}`;

export async function loadLimit(userKey: string): Promise<Amount | null> {
  const raw = await AsyncStorage.getItem(key(userKey));
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<Amount>;
    return typeof v.currency === "string" && Number.isSafeInteger(v.minor) && (v.minor as number) > 0 ? { currency: v.currency, minor: v.minor as number } : null;
  } catch {
    return null;
  }
}

export async function saveLimit(userKey: string, limit: Amount): Promise<void> {
  await AsyncStorage.setItem(key(userKey), JSON.stringify(limit));
}

export async function clearLimit(userKey: string): Promise<void> {
  await AsyncStorage.removeItem(key(userKey));
}

const countBillsKey = (userKey: string) => `kitty.owingLimit.countBills.${userKey}`;

/** Whether bills count toward the limit. On unless this person turned it off. */
export async function loadCountBills(userKey: string): Promise<boolean> {
  return (await AsyncStorage.getItem(countBillsKey(userKey))) !== "false";
}

export async function saveCountBills(userKey: string, on: boolean): Promise<void> {
  await AsyncStorage.setItem(countBillsKey(userKey), on ? "true" : "false");
}

/** The signed-in user's limit and whether bills count toward it; `loaded` is false until both have been read. */
export function useOwingLimit(): {
  limit: Amount | null;
  countBills: boolean;
  loaded: boolean;
  save(limit: Amount): Promise<void>;
  clear(): Promise<void>;
  setCountBills(on: boolean): Promise<void>;
} {
  const { userKey } = useOffline();
  const [limit, setLimit] = useState<Amount | null>(null);
  const [countBills, setCountBillsState] = useState(true);
  const [loaded, setLoaded] = useState(false);
  // Read again whenever the screen comes back into view: the limit is set on its own screen.
  useFocusEffect(
    useCallback(() => {
      let live = true;
      if (!userKey) return;
      void Promise.all([loadLimit(userKey), loadCountBills(userKey)]).then(([l, c]) => {
        if (!live) return;
        setLimit(l);
        setCountBillsState(c);
        setLoaded(true);
      });
      return () => {
        live = false;
      };
    }, [userKey]),
  );
  const save = useCallback(
    async (l: Amount) => {
      if (!userKey) return;
      await saveLimit(userKey, l);
      setLimit(l);
    },
    [userKey],
  );
  const clear = useCallback(async () => {
    if (!userKey) return;
    await clearLimit(userKey);
    setLimit(null);
  }, [userKey]);
  const setCountBills = useCallback(
    async (on: boolean) => {
      if (!userKey) return;
      await saveCountBills(userKey, on);
      setCountBillsState(on);
    },
    [userKey],
  );
  return { limit, countBills, loaded, save, clear, setCountBills };
}
