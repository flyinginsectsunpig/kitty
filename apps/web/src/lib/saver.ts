import { nextKey, maybeSaved, type Saved } from "./saved";

export type SaverState = { busy: boolean; error?: string };

export type SaverDeps = {
  /** Keeps what the table shows while a save is on its way; each `hold` gets its `release`. */
  hold(): void;
  release(): void;
  /** Draws the page again: after a save that may have gone through, the figures on screen may be old. */
  refresh(): void;
  fresh(): string;
  changed(state: SaverState): void;
  /** An error code in words. */
  describe(code: string): string | undefined;
  /** How long a save may take before it counts as lost. */
  timeoutMs?: number;
};

const LOST = "Couldn't reach Kitty. Press again: it won't be saved twice.";

/**
 * One form's saving, without React so it can be driven with fakes: one save at a time, the Idempotency-Key kept while the last try may have
 * gone through, the hold always let go, and a save that takes too long counted as lost. `send` gets the key and a signal that aborts when
 * the try is given up: its late answer is ignored, and it should not leave a note once the signal is aborted.
 */
export function createSaver(deps: SaverDeps) {
  const timeoutMs = deps.timeoutMs ?? 30_000;
  let key: string | null = null;
  let sending = false;

  async function save<T>(send: (key: string, signal: AbortSignal) => Promise<Saved<T>>): Promise<T | null> {
    if (sending) return null;
    sending = true;
    deps.changed({ busy: true });
    deps.hold();
    const giveUp = new AbortController();
    const tried = (key ??= deps.fresh());
    let timer: ReturnType<typeof setTimeout> | undefined;
    let result: Saved<T> | "lost" = "lost";
    try {
      result = await Promise.race([
        send(tried, giveUp.signal),
        new Promise<"lost">((resolve) => {
          timer = setTimeout(() => {
            giveUp.abort();
            resolve("lost");
          }, timeoutMs);
        }),
      ]);
    } catch {
      // The reply never came: it may or may not have been saved.
    } finally {
      clearTimeout(timer);
      deps.release();
      sending = false;
    }
    key = nextKey(tried, result, deps.fresh);
    if (maybeSaved(result)) deps.refresh();
    const error = result === "lost" ? LOST : result.ok ? undefined : (deps.describe(result.error) ?? undefined);
    deps.changed({ busy: false, error });
    return result !== "lost" && result.ok ? result.data : null;
  }

  return { save };
}
