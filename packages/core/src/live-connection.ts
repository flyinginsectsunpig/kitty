import { retryDelayMs } from "./table-state";

/** The parts of a SignalR connection to the table hub that keepLive uses. */
export interface LiveHub {
  start(): Promise<void>;
  stop(): Promise<void>;
  joinSession(): Promise<void>;
  onChanged(cb: (e: { version: number; status: string }) => void): void;
  onReconnected(cb: () => void): void;
  onClosed(cb: () => void): void;
}

export type LiveDeps = {
  /** A fresh read-only token for this bill, or null when the viewer can no longer see it. */
  fetchToken: () => Promise<string | null>;
  createHub: (token: string) => LiveHub;
  onChanged: (e: { version: number; status: string }) => void;
  /** Events may have been missed: re-fetch the bill. */
  onResync: () => void;
  /** False while nobody can see the bill (a hidden tab, the app in the background): nothing is re-fetched for them. */
  isWatching: () => boolean;
  /** setTimeout, returning a cancel function. */
  schedule: (fn: () => void, ms: number) => () => void;
};

/** The longest an open connection goes without a re-fetch: an announcement can be lost without the connection closing. */
export const RECOVERY_MS = 5_000;

/**
 * Keeps one bill's live connection up until the returned function is called. A connection the server stops
 * accepting (it restarted and no longer knows the token) or that closes for good is thrown away and replaced
 * with one on a fresh token, with back-off, so the screen never goes quietly stale. While joined it also re-fetches
 * every RECOVERY_MS, in case an announcement never arrived. Returns a stop function.
 */
export function keepLive(deps: LiveDeps): () => void {
  let stopped = false;
  let current: LiveHub | null = null;
  let failures = 0;
  let cancelRetry: (() => void) | null = null;
  let cancelRecovery: (() => void) | null = null;

  const recoverLater = () => {
    cancelRecovery = deps.schedule(() => {
      recoverLater();
      if (deps.isWatching()) deps.onResync();
    }, RECOVERY_MS);
  };

  const startOver = (hub: LiveHub) => {
    if (stopped || hub !== current) return; // already replaced, or closed by us
    current = null;
    cancelRecovery?.();
    cancelRecovery = null;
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
      const token = await deps.fetchToken();
      if (stopped) return;
      if (!token) {
        deps.onResync(); // settles whether the bill is closed for this viewer
        return;
      }

      hub = deps.createHub(token);
      current = hub;
      const self = hub;
      hub.onChanged(deps.onChanged);
      hub.onReconnected(() => {
        // Joined first: a change between the re-fetch and the join would be announced to nobody.
        self.joinSession().then(
          () => {
            if (self === current) deps.onResync();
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
      recoverLater();
      deps.onResync(); // pick up anything that changed before the connection was up
    } catch {
      if (hub) startOver(hub);
      else if (!stopped) cancelRetry = deps.schedule(() => void connect(), retryDelayMs(failures++));
    }
  };
  void connect();

  return () => {
    stopped = true;
    cancelRetry?.();
    cancelRecovery?.();
    const hub = current;
    current = null;
    void hub?.stop().catch(() => undefined);
  };
}
