import { createHash } from "node:crypto";
import { type Page, expect, test } from "@playwright/test";

// Keycloak's sign-in pages in Kitty's look (infra/keycloak-theme).
// docs/superpowers/specs/2026-12-12-kitty-redesign-3-sign-in-design.md

/** Opens Keycloak's sign-in page directly, the way the web app sends people there. */
async function openSignIn(page: Page): Promise<void> {
  const query = new URLSearchParams({
    client_id: "kitty-web",
    redirect_uri: `${process.env.E2E_BASE_URL}/api/auth/callback/keycloak`,
    response_type: "code",
    scope: "openid",
    code_challenge: createHash("sha256").update("e2e".repeat(20)).digest("base64url"), // the realm requires PKCE
    code_challenge_method: "S256",
  });
  await page.goto(`/auth/realms/kitty/protocol/openid-connect/auth?${query}`);
  await expect(page.locator("#kc-login")).toBeVisible();
}

test("signing in uses the Kitty theme", async ({ page }) => {
  await openSignIn(page);
  expect(await page.content()).toContain("/login/kitty/");
});

test("the account page and the admin console still open", async ({ request }) => {
  expect((await request.get("/auth/realms/kitty/account/")).status()).toBe(200);
  expect((await request.get(`${process.env.E2E_KEYCLOAK_ADMIN_URL}/admin/master/console/`)).status()).toBe(200);
});
