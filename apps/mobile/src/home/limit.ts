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

/**
 * The signed-in user's limit; `loaded` is false until it has been read. Only what I owe friends counts toward it. An
 * older "count bills" setting may still be stored beside it: it's no longer read, and left where it is.
 */
export function useOwingLimit(): {
  limit: Amount | null;
  loaded: boolean;
  save(limit: Amount): Promise<void>;
  clear(): Promise<void>;
} {
  const { userKey } = useOffline();
  const [limit, setLimit] = useState<Amount | null>(null);
  const [loaded, setLoaded] = useState(false);
  // Read again whenever the screen comes back into view: the limit is set on its own screen.
  useFocusEffect(
    useCallback(() => {
      let live = true;
      if (!userKey) return;
      void loadLimit(userKey).then((l) => {
        if (!live) return;
        setLimit(l);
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
  return { limit, loaded, save, clear };
}
