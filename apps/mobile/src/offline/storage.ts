import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * The phone's own storage for the offline cache and queue (phase 6a), always under the signed-in user's key:
 * `kitty:<userKey>:…`, so another account on the same phone never sees or sends it. Unreadable data (a crash halfway
 * through a write, say) counts as empty: offline mode must never be the thing that stops the app opening.
 */
export const userPrefix = (user: string) => `kitty:${user}:`;

export async function readJson<T>(key: string): Promise<T | null> {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw === null ? null : (JSON.parse(raw) as T);
  } catch (e) {
    console.warn(`offline storage: ignoring unreadable ${key}`, e);
    return null;
  }
}

export async function writeJson(key: string, value: unknown): Promise<void> {
  await AsyncStorage.setItem(key, JSON.stringify(value));
}

export async function removeKeys(keys: readonly string[]): Promise<void> {
  if (keys.length) await AsyncStorage.multiRemove(keys);
}

export async function keysWithPrefix(prefix: string): Promise<string[]> {
  return (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith(prefix));
}
