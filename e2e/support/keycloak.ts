// Users for the tests, created through Keycloak's admin REST API on the E2E stack (127.0.0.1:8180, never public):
// already verified and with nothing left to do, so no email is needed.
const adminUrl = () => process.env.E2E_KEYCLOAK_ADMIN_URL ?? "http://127.0.0.1:8180/auth";

async function adminToken(): Promise<string> {
  const password = process.env.KEYCLOAK_ADMIN_PASSWORD;
  if (!password) throw new Error("KEYCLOAK_ADMIN_PASSWORD is not set: start the stack with deploy/compose/e2e-up.sh");
  const res = await fetch(`${adminUrl()}/realms/master/protocol/openid-connect/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "password", client_id: "admin-cli", username: "admin", password }),
  });
  if (!res.ok) throw new Error(`Keycloak admin token: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { access_token: string }).access_token;
}

export interface NewUser {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
}

export async function createKeycloakUser(user: NewUser): Promise<void> {
  const res = await fetch(`${adminUrl()}/admin/realms/kitty/users`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await adminToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      username: user.email,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      enabled: true,
      emailVerified: true,
      requiredActions: [],
      credentials: [{ type: "password", value: user.password, temporary: false }],
    }),
  });
  if (res.status !== 201) throw new Error(`Keycloak create user: ${res.status} ${await res.text()}`);
}
