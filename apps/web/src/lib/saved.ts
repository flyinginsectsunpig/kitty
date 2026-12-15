/** What every action that changes something returns: the thing saved, or the ledger's error code. Actions never redirect. */
export type Saved<T = null> = { ok: true; data: T } | { ok: false; error: string };

/** Errors that say nothing about whether it went through: pressing again must replay the same save, not make a second one. */
const MAYBE_SAVED = new Set(["unexpected", "request_in_progress"]);

/**
 * The Idempotency-Key for the next press. It stays while the last one may have reached the ledger (the reply was lost, the ledger was
 * busy or broke) so the ledger answers with what it already did; after a success or a refusal, the next press is a new save.
 */
export function nextKey(key: string, result: Saved<unknown> | "lost", fresh: () => string): string {
  if (result === "lost") return key;
  if (!result.ok && (MAYBE_SAVED.has(result.error) || /^5\d\d$/.test(result.error))) return key;
  return fresh();
}
