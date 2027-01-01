import { randomBytes, randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { groupName } from "./group";
import { createUser, type Person } from "./people";

// The companion site has no page to make a group or a table, so the tests make them the way the app does: through the
// ledger's public API (/api), as a signed-in person.

const adminUrl = () => process.env.E2E_KEYCLOAK_ADMIN_URL ?? "http://127.0.0.1:8180/auth";
const form = (fields: Record<string, string>) => ({
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(fields),
});

/**
 * A Keycloak client that swaps an email and password for a ledger token. Kitty's own clients don't allow that, so this
 * worker makes one with a random name and secret, on the throwaway E2E stack only (load/lib/keycloak.js does the same).
 */
async function createTokenClient(): Promise<{ id: string; secret: string }> {
  const password = process.env.KEYCLOAK_ADMIN_PASSWORD;
  if (!password) throw new Error("KEYCLOAK_ADMIN_PASSWORD is not set: start the stack with deploy/compose/e2e-up.sh");
  const signedIn = await fetch(
    `${adminUrl()}/realms/master/protocol/openid-connect/token`,
    form({ grant_type: "password", client_id: "admin-cli", username: "admin", password }),
  );
  if (!signedIn.ok) throw new Error(`Keycloak admin token: ${signedIn.status} ${await signedIn.text()}`);
  const { access_token } = (await signedIn.json()) as { access_token: string };

  const client = { id: `kitty-e2e-${randomBytes(4).toString("hex")}`, secret: randomBytes(24).toString("hex") };
  const created = await fetch(`${adminUrl()}/admin/realms/kitty/clients`, {
    method: "POST",
    headers: { Authorization: `Bearer ${access_token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      clientId: client.id,
      secret: client.secret,
      publicClient: false,
      directAccessGrantsEnabled: true,
      standardFlowEnabled: false,
      protocolMappers: [{
        name: "ledger-audience",
        protocol: "openid-connect",
        protocolMapper: "oidc-audience-mapper",
        config: { "included.client.audience": "kitty-ledger", "access.token.claim": "true", "id.token.claim": "false" },
      }],
    }),
  });
  if (created.status !== 201) throw new Error(`Keycloak create client: ${created.status} ${await created.text()}`);
  return client;
}

let tokenClient: ReturnType<typeof createTokenClient> | undefined;

export interface AppUser {
  person: Person;
  /** A ledger call as this person, as the app makes it. Fails the test unless it works. */
  call<T>(method: "GET" | "POST" | "PUT", path: string, data?: unknown): Promise<T>;
}

/** Someone signed in to the app, without a browser. */
export async function appUser(request: APIRequestContext, firstName = "Thandi"): Promise<AppUser> {
  const person = await createUser(firstName);
  const client = await (tokenClient ??= createTokenClient());
  // Through the public realm address: the ledger only takes tokens from that issuer.
  const signedIn = await request.post("/auth/realms/kitty/protocol/openid-connect/token", {
    form: {
      grant_type: "password", client_id: client.id, client_secret: client.secret,
      username: person.email, password: person.password, scope: "openid profile email",
    },
  });
  if (!signedIn.ok()) throw new Error(`Token for ${person.email}: ${signedIn.status()} ${await signedIn.text()}`);
  const { access_token } = (await signedIn.json()) as { access_token: string };

  return {
    person,
    async call<T>(method: "GET" | "POST" | "PUT", path: string, data?: unknown): Promise<T> {
      const response = await request.fetch(`/api${path}`, {
        method,
        data,
        headers: { Authorization: `Bearer ${access_token}`, ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }) },
      });
      if (!response.ok()) throw new Error(`${method} ${path}: ${response.status()} ${await response.text()}`);
      return (await response.json()) as T;
    },
  };
}

export interface AppGroup {
  id: string;
  name: string;
  host: AppUser;
  memberId: string;
}

export async function appGroup(request: APIRequestContext, what = "Braai"): Promise<AppGroup> {
  const host = await appUser(request);
  const id = randomUUID();
  const name = groupName(what);
  const group = await host.call<{ members: { id: string }[] }>("POST", "/groups", { id, name, baseCurrency: "ZAR", kind: "casual" });
  return { id, name, host, memberId: group.members[0]!.id };
}

export async function appInvite(group: AppGroup): Promise<string> {
  return (await group.host.call<{ token: string }>("POST", `/groups/${group.id}/invites`, { memberId: null })).token;
}

export interface AppTable {
  sessionId: string;
  /** What the QR code on the host's phone says, from this site on. */
  link: string;
  lock(): Promise<void>;
  cancel(): Promise<void>;
}

/** A bill the group's host has started and typed in, with nothing claimed. */
export async function appTable(group: AppGroup, title: string, items: { name: string; minor: number }[]): Promise<AppTable> {
  const sessionId = randomUUID();
  const sessions = `/groups/${group.id}/table-sessions`;
  await group.host.call("POST", sessions, { id: sessionId, title, currency: "ZAR", payerMemberId: group.memberId });
  await group.host.call("PUT", `${sessions}/${sessionId}/items`, {
    items: items.map((item) => ({ id: randomUUID(), description: item.name, quantity: 1, lineTotalMinor: item.minor })),
  });
  const move = async (to: "lock" | "cancel") => void (await group.host.call("POST", `${sessions}/${sessionId}/${to}`));
  return { sessionId, link: `/t/${sessionId}?g=${group.id}`, lock: () => move("lock"), cancel: () => move("cancel") };
}
