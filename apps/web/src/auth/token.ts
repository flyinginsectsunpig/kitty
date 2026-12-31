import "server-only";
import { getToken } from "next-auth/jwt";
import { headers } from "next/headers";
import { fullWeb } from "@/lib/companion";
import { refreshAccessToken, type AuthToken } from "./refresh";

/**
 * The caller's Keycloak access token, for the full website. On the companion site it's always null, so nothing
 * retired reads or changes a member's data, however its server action was reached.
 */
export async function getAccessToken(): Promise<string | null> {
  return fullWeb() ? readAccessToken() : null;
}

/** The caller's token for a table they were sent to by its QR code, on either site. Only lib/table.ts may use it. */
export async function getTableAccessToken(): Promise<string | null> {
  return readAccessToken();
}

/**
 * Read from the encrypted session cookie on the server.
 * The proxy refreshes and re-saves the cookie; if this request still carries an expiring token
 * we refresh in memory too, so the ledger call never goes out with a dead token.
 */
async function readAccessToken(): Promise<string | null> {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET must be set.");

  const token = (await getToken({
    req: { headers: await headers() },
    secret,
    secureCookie: (process.env.AUTH_URL ?? "").startsWith("https://"),
  })) as AuthToken | null;
  if (!token || token.error) return null;

  const fresh = await refreshAccessToken(token, Math.floor(Date.now() / 1000));
  return fresh.error ? null : (fresh.accessToken ?? null);
}
