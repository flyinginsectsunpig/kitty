import { keysWithPrefix, readJson, removeKeys, userPrefix, writeJson } from "./storage";

/** A copy of what the ledger last sent, and when (shown as "Offline · last updated HH:MM"). */
export type Cached<T> = { data: T; savedAt: number };

const key = (user: string, name: string) => `${userPrefix(user)}cache:${name}`;

export async function readCache<T>(user: string, name: string): Promise<Cached<T> | null> {
  const cached = await readJson<Cached<T>>(key(user, name));
  return cached && typeof cached.savedAt === "number" ? cached : null;
}

export async function writeCache<T>(user: string, name: string, data: T): Promise<void> {
  await writeJson(key(user, name), { data, savedAt: Date.now() } satisfies Cached<T>);
}

export async function dropCache(user: string, name: string): Promise<void> {
  await removeKeys([key(user, name)]);
}

/** Everything cached for this user (on sign-out). The queue is not cache: it keeps its own rule. */
export async function clearUserCache(user: string): Promise<void> {
  await removeKeys(await keysWithPrefix(`${userPrefix(user)}cache:`));
}
