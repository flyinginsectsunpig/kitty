/** What every action that changes something returns: the thing saved, or the ledger's error code. Actions never redirect. */
export type Saved<T = null> = { ok: true; data: T } | { ok: false; error: string };

/** What the ledger said went wrong, as the action gives it. Anything from the ledger's own side (status 500 and up) says nothing about whether it was saved. */
export function failure(code: string, status: number): Saved<never> {
  return { ok: false, error: status >= 500 ? "unexpected" : code };
}

/** The save may have reached the ledger without us knowing: the reply was lost, or the ledger was busy or broke. */
export function maybeSaved(result: Saved<unknown> | "lost"): boolean {
  return result === "lost" || (!result.ok && (result.error === "unexpected" || result.error === "request_in_progress"));
}

/**
 * The Idempotency-Key for the next press. It stays while the last one may have reached the ledger, so the ledger answers with what it
 * already did; after a success or a refusal, the next press is a new save.
 */
export function nextKey(key: string, result: Saved<unknown> | "lost", fresh: () => string): string {
  return maybeSaved(result) ? key : fresh();
}
