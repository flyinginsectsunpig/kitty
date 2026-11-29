import type { LedgerClient, LedgerProblem } from "@kitty/api-client";
import { problemMessage } from "../hooks/useAction";
import { listQueue, markFailed, removeItem } from "./queue";

/**
 * Answers that mean "not now" rather than "no": the server or the way to it is busy or out (5xx, 408), the first save
 * with this key is still running (409 request_in_progress), too many writes this minute (429), a token it doesn't accept
 * yet (401), or a 4xx that isn't a ledger answer at all (no problem code: a proxy page during a deploy). The expense
 * stays waiting for the next sync. Only a ledger refusal with a code marks it failed.
 */
function tryLater(status: number, code: string | undefined): boolean {
  return status >= 500 || status === 408 || status === 429 || status === 401 || (status === 409 && code === "request_in_progress") || !code;
}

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
 * - a ledger refusal with a problem code: it's marked failed with the reason and the pass goes on;
 * - "not now" answers (tryLater) or no connection: it stays waiting and the pass stops, to retry on the next trigger.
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
      const code = (error as LedgerProblem | undefined)?.code;
      if (status < 300 || (status === 409 && code === "already_exists")) {
        await removeItem(user, item.id);
        result.sent++;
      } else if (tryLater(status, code)) {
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
