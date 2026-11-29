import { createLedgerClient, type LedgerClient } from "@kitty/api-client";
import { randomUUID } from "expo-crypto";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useAuth } from "./auth/AuthProvider";
import { config } from "./config";

const LedgerContext = createContext<LedgerClient | null>(null);

/** How long a ledger request may take. React Native's fetch on Android never gives up on its own (one bar of signal). */
export const REQUEST_TIMEOUT_MS = 15_000;

/**
 * The app's ledger client. Idempotency keys come from expo-crypto: React Native has no global `crypto`. Every request
 * gives up after `timeoutMs` (it rejects like a dropped connection), so a save is queued and a sync stops instead of
 * hanging. A request that did land meanwhile is replayed with the same key later, so giving up never duplicates.
 */
export function makeLedgerClient(
  baseUrl: string,
  getToken: () => Promise<string>,
  fetchFn: (request: Request) => Promise<Response> = (r) => fetch(r),
  timeoutMs = REQUEST_TIMEOUT_MS,
): LedgerClient {
  const timed = (request: Request): Promise<Response> => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const giveUp = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        abort.abort();
        reject(new TypeError("Network request timed out"));
      }, timeoutMs);
    });
    return Promise.race([fetchFn(new Request(request, { signal: abort.signal })), giveUp]).finally(() => clearTimeout(timer));
  };
  return createLedgerClient(baseUrl, getToken, timed, randomUUID);
}

/** The ledger API client for the signed-in user. Tests pass their own `client` (a real client over a fake fetch). */
export function LedgerProvider({ client, children }: { client?: LedgerClient; children: ReactNode }) {
  const { getAccessToken } = useAuth();
  const value = useMemo(() => client ?? makeLedgerClient(config.apiUrl, getAccessToken), [client, getAccessToken]);
  return <LedgerContext.Provider value={value}>{children}</LedgerContext.Provider>;
}

export function useLedger(): LedgerClient {
  const value = useContext(LedgerContext);
  if (!value) throw new Error("useLedger must be used inside LedgerProvider.");
  return value;
}
