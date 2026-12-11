import createClient, { type Client, type Middleware } from "openapi-fetch";
import type { components, paths } from "./schema";

export type { components, paths };
export type Schemas = components["schemas"];
export type GroupDto = Schemas["GroupDto"];
export type GroupSummaryDto = Schemas["GroupSummaryDto"];
export type MemberDto = Schemas["MemberDto"];
export type ExpenseDto = Schemas["ExpenseDto"];
export type ExpenseWriteDto = Schemas["ExpenseWriteDto"];
export type ExpensePageDto = Schemas["ExpensePageDto"];
export type BalancesDto = Schemas["BalancesDto"];
export type SettlementDto = Schemas["SettlementDto"];
export type ConvertedBalanceDto = Schemas["ConvertedBalanceDto"];
export type FxRateDto = Schemas["FxRateDto"];
export type PersonalDto = Schemas["PersonalDto"];
export type BillLineDto = Schemas["BillLineDto"];
export type RecurringDto = Schemas["RecurringDto"];
export type RecurringWriteDto = Schemas["RecurringWriteDto"];
export type ActivityDto = Schemas["ActivityDto"];
export type SpinDto = Schemas["SpinDto"];
export type SpinEntryDto = Schemas["SpinEntryDto"];
export type SpinPreviewDto = Schemas["SpinPreviewDto"];
export type SpinWriteDto = Schemas["SpinWriteDto"];
export type WrappedDto = Schemas["WrappedDto"];
export type InvitePreviewDto = Schemas["InvitePreviewDto"];
export type NotificationSettingsDto = Schemas["NotificationSettingsDto"];
export type NotificationSettingsWriteDto = Schemas["NotificationSettingsWriteDto"];
export type LedgerClient = Client<paths>;

/** Problem-details error body from the ledger; `code` is stable and safe to switch on. */
export type LedgerProblem = { status?: number; title?: string; detail?: string; code?: string };

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * A typed ledger client. Every request carries the bearer token; every mutation carries an
 * Idempotency-Key — the caller's (e.g. one rendered into a form, so double-submits replay) or a fresh UUID.
 * `newKey` makes those UUIDs; React Native has no global `crypto`, so the app passes expo-crypto's.
 */
export function createLedgerClient(
  baseUrl: string,
  getToken: () => Promise<string>,
  fetchFn?: (request: Request) => Promise<Response>,
  newKey: () => string = () => crypto.randomUUID(),
): LedgerClient {
  const client = createClient<paths>({ baseUrl, ...(fetchFn ? { fetch: fetchFn } : {}) });
  const auth: Middleware = {
    async onRequest({ request }) {
      request.headers.set("Authorization", `Bearer ${await getToken()}`);
      if (MUTATING.has(request.method) && !request.headers.has("Idempotency-Key"))
        request.headers.set("Idempotency-Key", newKey());
      return request;
    },
  };
  client.use(auth);
  return client;
}

export type TableSessionDto = Schemas["TableSessionDto"];
export type ActiveTableDto = Schemas["ActiveTableDto"];
export type ListenTokenDto = Schemas["ListenTokenDto"];

/** A client for someone at the table without an account: only the /guest/… routes accept this token. */
export function createGuestLedgerClient(
  baseUrl: string,
  guestToken: string,
  fetchFn?: (request: Request) => Promise<Response>,
): LedgerClient {
  const client = createClient<paths>({ baseUrl, ...(fetchFn ? { fetch: fetchFn } : {}) });
  client.use({
    onRequest({ request }) {
      request.headers.set("Authorization", `Guest ${guestToken}`);
      return request;
    },
  });
  return client;
}

/** A client with no credentials, for anonymous routes such as joining a table as a guest. */
export function createAnonymousLedgerClient(baseUrl: string, fetchFn?: (request: Request) => Promise<Response>): LedgerClient {
  return createClient<paths>({ baseUrl, ...(fetchFn ? { fetch: fetchFn } : {}) });
}
