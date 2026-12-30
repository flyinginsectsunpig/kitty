import { retryDelayMs } from "./table-state";

/** The parts of a SignalR connection to the table hub that keepLive uses. */
export interface LiveHub {
  start(): Promise<void>;
  stop(): Promise<void>;
  joinSession(): Promise<void>;
  onChanged(cb: (e: { version: number; status: string }) => void): void;
  onReconnecting(cb: () => void): void;
  onReconnected(cb: () => void): void;
  onClosed(cb: () => void): void;
}

/** setTimeout, returning a cancel function. */
export type Schedule = (fn: () => void, ms: number) => () => void;

export type LiveDeps = {
  /** A fresh read-only token for this bill, or null when the viewer can no longer see it. */
  fetchToken: (signal: AbortSignal) => Promise<string | null>;
  createHub: (token: string) => LiveHub;
  onChanged: (e: { version: number; status: string }) => void;
  /**
   * Events may have been missed: re-fetch the bill. After "joined" only a read started now will do; for a "check" one
   * that is already on its way is as good, and must be left to finish.
   */
  onResync: (why: "joined" | "check") => void;
  /** The connection was lost, or couldn't be made, and is being tried again: until the next "joined", nothing is announced. */
  onInterrupted: () => void;
  /** False while nobody can see the bill (a hidden tab, the app in the background): nothing is re-fetched for them. */
  isWatching: () => boolean;
  schedule: Schedule;
};

/** The longest a bill goes without a re-fetch: a connection can be slow to open, or lose an announcement without closing. */
export const RECOVERY_MS = 5_000;

/** The longest a listen token, or at first the bill, may take to read, body included. One that hangs would hold up every later one. */
export const READ_TIMEOUT_MS = 8_000;

/**
 * How long the next read of the bill may take, after `timeouts` that ran out of time since the last fresh answer: on a
 * slow connection every read may need longer than READ_TIMEOUT_MS, and none would ever finish.
 */
export function snapshotTimeoutMs(timeouts: number): number {
  if (timeouts === 0) return READ_TIMEOUT_MS;
  return timeouts === 1 ? 20_000 : 30_000;
}

/**
 * Starts one read and reports how it went, once: a read that takes longer than `timeoutMs` is aborted and has
 * failed (`timedOut`), whatever it answers later. Returns a cancel function, which aborts it and reports nothing.
 */
export function startRead<T>(
  read: (signal: AbortSignal) => Promise<T>,
  schedule: Schedule,
  onAnswer: (answer: T) => void,
  onFailed: (error: unknown, timedOut: boolean) => void,
  timeoutMs = READ_TIMEOUT_MS,
): () => void {
  const abort = new AbortController();
  let over = false;
  const cancelTimeout = schedule(() => {
    over = true;
    abort.abort();
    onFailed(new Error("The read took too long."), true);
  }, timeoutMs);
  const finish = (report: () => void) => {
    if (over) return;
    over = true;
    cancelTimeout();
    report();
  };
  read(abort.signal).then(
    (answer) => finish(() => onAnswer(answer)),
    (error: unknown) => finish(() => onFailed(error, false)),
  );
  return () => finish(() => abort.abort());
}

/**
 * Keeps one bill's live connection up until the returned function is called. A connection the server stops
 * accepting (it restarted and no longer knows the token) or that closes for good is thrown away and replaced
 * with one on a fresh token, with back-off, so the screen never goes quietly stale. Connected or not, it also
 * re-fetches every RECOVERY_MS, in case an announcement never arrived. Returns a stop function.
 */
export function keepLive(deps: LiveDeps): () => void {
  let stopped = false;
  let current: LiveHub | null = null;
  let failures = 0;
  let cancelToken: (() => void) | null = null;
  let cancelRetry: (() => void) | null = null;
  let cancelRecovery: (() => void) | null = null;

  const recoverLater = () => {
    cancelRecovery = deps.schedule(() => {
      recoverLater();
      if (deps.isWatching()) deps.onResync("check");
    }, RECOVERY_MS);
  };

  const startOver = (hub: LiveHub) => {
    if (stopped || hub !== current) return; // already replaced, or closed by us
    current = null;
    deps.onInterrupted();
    void hub.stop().catch(() => undefined);
    cancelRetry = deps.schedule(() => {
      cancelRetry = null;
      void connect();
    }, retryDelayMs(failures++));
  };

  const connect = async () => {
    if (stopped) return;
    let hub: LiveHub | null = null;
    try {
      const token = await new Promise<string | null>((resolve, reject) => {
        cancelToken = startRead(deps.fetchToken, deps.schedule, resolve, reject);
      });
      if (stopped) return;
      if (!token) {
        cancelRecovery?.();
        deps.onResync("check"); // settles whether the bill is closed for this viewer
        return;
      }

      hub = deps.createHub(token);
      current = hub;
      const self = hub;
      hub.onChanged(deps.onChanged);
      hub.onReconnecting(() => {
        if (self === current) deps.onInterrupted();
      });
      hub.onReconnected(() => {
        // Joined first: a change between the re-fetch and the join would be announced to nobody.
        self.joinSession().then(
          () => {
            if (self === current) deps.onResync("joined");
          },
          () => startOver(self),
        );
      });
      hub.onClosed(() => startOver(self));

      await hub.start();
      if (stopped) return;
      await hub.joinSession();
      if (hub !== current) return; // stopped, or closed while joining
      failures = 0;
      deps.onResync("joined"); // pick up anything that changed before the connection was up
    } catch {
      if (hub) startOver(hub);
      else if (!stopped) {
        deps.onInterrupted();
        cancelRetry = deps.schedule(() => void connect(), retryDelayMs(failures++));
      }
    }
  };
  recoverLater();
  void connect();

  return () => {
    stopped = true;
    cancelToken?.();
    cancelRetry?.();
    cancelRecovery?.();
    const hub = current;
    current = null;
    void hub?.stop().catch(() => undefined);
  };
}
