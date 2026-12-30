import { createLedgerClient, type LedgerClient } from "@kitty/api-client";
import { snapshotTimeoutMs } from "@kitty/core";
import { randomUUID } from "expo-crypto";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useAuth } from "./auth/AuthProvider";
import { config } from "./config";

/** The same ledger, only for the live bill's re-fetches: they set their own, adaptive limit, which may be a longer one. */
type Snapshots = { snapshots: LedgerClient };
type AppLedger = LedgerClient & Partial<Snapshots>;

const LedgerContext = createContext<AppLedger | null>(null);

/** How long a ledger request may take. React Native's fetch on Android never gives up on its own (one bar of signal). */
export const REQUEST_TIMEOUT_MS = 15_000;

/** The same for a live bill's re-fetch: the longest that startRead ever gives one. */
export const SNAPSHOT_REQUEST_TIMEOUT_MS = snapshotTimeoutMs(Infinity);

/**
 * The app's ledger client. Idempotency keys come from expo-crypto: React Native has no global `crypto`. Every request
 * gives up after `timeoutMs` (it rejects like a dropped connection), so a save is queued and a sync stops instead of
 * hanging. A request that did land meanwhile is replayed with the same key later, so giving up never duplicates.
 * A caller that passes a signal can give up sooner.
 */
export function makeLedgerClient(
  baseUrl: string,
  getToken: () => Promise<string>,
  fetchFn: (request: Request) => Promise<Response> = (r) => fetch(r),
  timeoutMs = REQUEST_TIMEOUT_MS,
): LedgerClient & Snapshots {
  const timed = (limitMs: number) => (request: Request): Promise<Response> => {
    const cancelled = () => new TypeError("Network request cancelled");
    if (request.signal.aborted) return Promise.reject(cancelled());
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const giveUp = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        abort.abort();
        reject(new TypeError("Network request timed out"));
      }, limitMs);
      // Stays on once there's a response: its body may still be on its way.
      request.signal.addEventListener("abort", () => {
        abort.abort();
        reject(cancelled());
      });
    });
    return Promise.race([fetchFn(new Request(request, { signal: abort.signal })), giveUp]).finally(() => clearTimeout(timer));
  };
  const client = (limitMs: number) => createLedgerClient(baseUrl, getToken, timed(limitMs), randomUUID);
  return Object.assign(client(timeoutMs), { snapshots: client(SNAPSHOT_REQUEST_TIMEOUT_MS) });
}

/** The ledger API client for the signed-in user. Tests pass their own `client` (a real client over a fake fetch). */
export function LedgerProvider({ client, children }: { client?: AppLedger; children: ReactNode }) {
  const { getAccessToken } = useAuth();
  const value = useMemo(() => client ?? makeLedgerClient(config.apiUrl, getAccessToken), [client, getAccessToken]);
  return <LedgerContext.Provider value={value}>{children}</LedgerContext.Provider>;
}

export function useLedger(): AppLedger {
  const value = useContext(LedgerContext);
  if (!value) throw new Error("useLedger must be used inside LedgerProvider.");
  return value;
}
