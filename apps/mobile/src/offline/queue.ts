import type { ExpenseWriteDto } from "@kitty/api-client";
import { readJson, userPrefix, writeJson } from "./storage";

/**
 * An expense saved with no connection, waiting to reach the ledger. It keeps the expense id and the Idempotency-Key
 * of its first save for every replay, so sending it twice can never make two expenses.
 */
export type QueueItem = {
  id: string;
  groupId: string;
  groupName: string;
  idempotencyKey: string;
  body: ExpenseWriteDto;
  createdAt: number;
  state: "waiting" | "failed";
  /** Why the ledger refused it (shown as "Couldn't sync: …"). */
  lastError?: string;
};

const key = (user: string) => `${userPrefix(user)}queue`;

// Every change is read-modify-write of one list, so changes run one at a time.
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => {});
  return next;
}

async function read(user: string): Promise<QueueItem[]> {
  const items = await readJson<QueueItem[]>(key(user));
  return Array.isArray(items) ? items : [];
}

const update = (user: string, change: (items: QueueItem[]) => QueueItem[]) =>
  serial(async () => {
    await writeJson(key(user), change(await read(user)));
  });

/** Oldest first. */
export async function listQueue(user: string): Promise<QueueItem[]> {
  return serial(() => read(user));
}

/** Queues an expense; the same expense id queued again is ignored (it keeps its first key). */
export function enqueue(user: string, item: Omit<QueueItem, "createdAt" | "state">): Promise<void> {
  return update(user, (items) =>
    items.some((i) => i.id === item.id) ? items : [...items, { ...item, createdAt: Date.now(), state: "waiting" }]);
}

export function removeItem(user: string, id: string): Promise<void> {
  return update(user, (items) => items.filter((i) => i.id !== id));
}

export function markFailed(user: string, id: string, message: string): Promise<void> {
  return update(user, (items) => items.map((i) => (i.id === id ? { ...i, state: "failed", lastError: message } : i)));
}
