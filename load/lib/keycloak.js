// Keycloak for the load test, through its admin API on the E2E stack only (never production): a token client and
// real, verified users. Same approach as e2e/support/keycloak.ts.
import http from "k6/http";
import { randomHex } from "./ids.js";

const ADMIN = __ENV.KEYCLOAK_ADMIN_URL || "http://127.0.0.1:8180/auth";
const BASE = __ENV.BASE_URL || "http://kitty.localhost";
export const CLIENT_ID = "kitty-load";
const setup = { tags: { kind: "setup" } };

function must(res, what, ...ok) {
  if (!ok.includes(res.status)) throw new Error(`${what}: ${res.status} ${String(res.body).slice(0, 200)}`);
  return res;
}

export function adminToken() {
  const password = __ENV.KEYCLOAK_ADMIN_PASSWORD;
  if (!password) throw new Error("KEYCLOAK_ADMIN_PASSWORD is not set (start the stack with deploy/compose/e2e-up.sh)");
  const res = http.post(`${ADMIN}/realms/master/protocol/openid-connect/token`,
    { grant_type: "password", client_id: "admin-cli", username: "admin", password }, setup);
  return must(res, "Keycloak admin token", 200).json("access_token");
}

/**
 * The load test's own client: confidential, password grant on, tokens for the ledger (audience kitty-ledger) that
 * last 15 minutes, so a run never outlives its tokens. Created in this stack at run time; the realm file is untouched.
 */
export function ensureLoadClient(admin) {
  const secret = randomHex(24);
  const headers = { Authorization: `Bearer ${admin}`, "Content-Type": "application/json" };
  const body = JSON.stringify({
    clientId: CLIENT_ID,
    publicClient: false,
    secret,
    directAccessGrantsEnabled: true,
    standardFlowEnabled: false,
    attributes: { "access.token.lifespan": "900" },
    protocolMappers: [{
      name: "ledger-audience",
      protocol: "openid-connect",
      protocolMapper: "oidc-audience-mapper",
      config: { "included.client.audience": "kitty-ledger", "access.token.claim": "true", "id.token.claim": "false" },
    }],
  });
  must(http.post(`${ADMIN}/admin/realms/kitty/clients`, body, { headers, ...setup }), "create kitty-load client", 201);
  return secret;
}

/**
 * A verified person with nothing left to do, so no email is needed. A fresh admin token each time: master-realm admin
 * tokens last 60 s, and creating 52 people (two password hashes each) can take longer on a slow runner.
 */
export function createUser(i) {
  const admin = adminToken();
  const id = randomHex(4);
  const user = { email: `load-${id}@kitty.test`, password: `Load-${randomHex(12)}`, name: `Load${i} ${id}` };
  const body = JSON.stringify({
    username: user.email, email: user.email, firstName: `Load${i}`, lastName: id,
    enabled: true, emailVerified: true, requiredActions: [],
    credentials: [{ type: "password", value: user.password, temporary: false }],
  });
  const headers = { Authorization: `Bearer ${admin}`, "Content-Type": "application/json" };
  must(http.post(`${ADMIN}/admin/realms/kitty/users`, body, { headers, ...setup }), `create user ${i}`, 201);
  return user;
}

/** An access token for the ledger, through the public realm URL (the issuer the ledger checks). */
export function userToken(user, clientSecret) {
  const res = http.post(`${BASE}/auth/realms/kitty/protocol/openid-connect/token`, {
    grant_type: "password", client_id: CLIENT_ID, client_secret: clientSecret,
    username: user.email, password: user.password, scope: "openid profile email",
  }, setup);
  return must(res, `token for ${user.email}`, 200).json("access_token");
}
