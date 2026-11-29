import type { LedgerClient, LedgerProblem } from "@kitty/api-client";
import { problemMessage } from "../hooks/useAction";
import { listQueue, markFailed, removeItem } from "./queue";

export type SyncResult = { sent: number; failed: number; stoppedOnNetwork: boolean };

// One sync (or discard) at a time, app-wide: two triggers at once (signal back + app foregrounded) must not send the
// same item twice in parallel.
let lock: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const next = lock.then(fn, fn);
  lock = next.catch(() => {});
  return next;
}

/**
 * Sends the user's waiting expenses, oldest first, each with the id and Idempotency-Key of its first save:
 * - 2xx: it's in the ledger, so it leaves the queue;
 * - 409 already_exists: its first save landed (the ledger forgets idempotency keys after 24 hours), so it leaves too;
 * - any other 4xx: the ledger refused it, so it's marked failed with the reason and the pass goes on;
 * - 5xx or no connection: it stays waiting and the pass stops, to retry on the next trigger.
 * Failed items aren't resent: only Discard removes them.
 */
export function syncQueue(user: string, ledger: LedgerClient): Promise<SyncResult> {
  return exclusive(async () => {
    const result: SyncResult = { sent: 0, failed: 0, stoppedOnNetwork: false };
    for (const item of await listQueue(user)) {
      if (item.state !== "waiting") continue;
      let status: number;
      let error: unknown;
      try {
        const res = await ledger.POST("/groups/{groupId}/expenses", {
          params: { path: { groupId: item.groupId } },
          body: item.body,
          headers: { "Idempotency-Key": item.idempotencyKey },
        });
        status = res.response.status;
        error = res.error;
      } catch {
        result.stoppedOnNetwork = true;
        break;
      }
      if (status < 300 || (status === 409 && (error as LedgerProblem | undefined)?.code === "already_exists")) {
        await removeItem(user, item.id);
        result.sent++;
      } else if (status >= 500) {
        result.stoppedOnNetwork = true;
        break;
      } else {
        await markFailed(user, item.id, problemMessage(error));
        result.failed++;
      }
    }
    return result;
  });
}

/** Removes a queued expense, waiting for any sync in flight so it can't race a save that's landing. */
export function discard(user: string, id: string): Promise<void> {
  return exclusive(() => removeItem(user, id));
}
