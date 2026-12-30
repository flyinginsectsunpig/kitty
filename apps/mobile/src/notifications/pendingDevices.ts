import { secureTokenStore } from "../auth/secure-store";

/** Enough for any real phone, and about what one secure store entry should hold (2 KB). The oldest go first. */
const MAX_TOKENS = 10;

// Changes run one at a time, so two at once can't lose a token.
let changes: Promise<unknown> = Promise.resolve();

/**
 * The Firebase tokens the ledger may have for `user` from this phone, oldest first: the phone's own, and earlier ones no
 * one could tell the ledger to forget (their session was over, or there was no connection). Kept only in the OS secure
 * store, one entry for each person. Rejects when it can't be read.
 */
export async function knownDevices(user: string): Promise<string[]> {
  await changes;
  return read(user);
}

/** Before the ledger is sent `token`, so it's known even if the app is killed before the answer. */
export function rememberDevice(user: string, token: string): Promise<void> {
  return change(user, (tokens) => (tokens.includes(token) ? tokens : [...tokens, token].slice(-MAX_TOKENS)));
}

/** The ledger has forgotten `token`. */
export function dropDevice(user: string, token: string): Promise<void> {
  return change(user, (tokens) => (tokens.includes(token) ? tokens.filter((t) => t !== token) : tokens));
}

/** Never rejects: push works without the secure store, and an entry that couldn't be changed is left as it was. */
function change(user: string, edit: (tokens: string[]) => string[]): Promise<void> {
  const next = changes.then(async () => {
    const tokens = await read(user);
    const edited = edit(tokens);
    if (edited === tokens) return;
    await (edited.length ? secureTokenStore.set(keyOf(user), JSON.stringify(edited)) : secureTokenStore.remove(keyOf(user)));
  });
  const settled = next.catch(() => {});
  changes = settled;
  return settled;
}

async function read(user: string): Promise<string[]> {
  const raw = await secureTokenStore.get(keyOf(user));
  try {
    const tokens: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(tokens) ? tokens.filter((t) => typeof t === "string") : [];
  } catch {
    return []; // damaged: start again
  }
}

/** The store's keys take only letters, digits, ".", "-" and "_": anything else in the `sub` is written as its code. */
const keyOf = (user: string) => `kitty.push-devices.${user.replace(/[^A-Za-z0-9-]/g, (c) => `_${c.charCodeAt(0).toString(16)}_`)}`;
