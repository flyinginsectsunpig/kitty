import { createHash } from "node:crypto";
import { type Page, expect, test } from "@playwright/test";
import { createUser, signIn } from "../support/people";

// Keycloak's sign-in pages in Kitty's look (infra/keycloak-theme).
// docs/superpowers/specs/2026-12-12-kitty-redesign-3-sign-in-design.md

/** Opens Keycloak's sign-in page directly, the way the web app sends people there. */
async function openSignIn(page: Page, more: Record<string, string> = {}): Promise<void> {
  const query = new URLSearchParams({
    client_id: "kitty-web",
    redirect_uri: `${process.env.E2E_BASE_URL}/api/auth/callback/keycloak`,
    response_type: "code",
    scope: "openid",
    code_challenge: createHash("sha256").update("e2e".repeat(20)).digest("base64url"), // the realm requires PKCE
    code_challenge_method: "S256",
    ...more,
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

/**
 * No line of the title runs under the cat. It sits on the card's top right, its tail curled up beside it (cat.ftl), so
 * the tail stays above the card: every line starts below the cat and stops short of the tail.
 */
async function expectTitleClearOfTheTail(page: Page): Promise<void> {
  const lines = await page.locator("#kc-page-title").evaluate((title) => {
    const range = document.createRange();
    range.selectNodeContents(title);
    return Array.from(range.getClientRects(), (line) => ({ top: line.top, right: line.right }));
  });
  const { cat, tail, card } = await page.locator("#kitty-cat").evaluate((svg) => {
    const box = (e: Element) => {
      const { left, right, top, bottom } = e.getBoundingClientRect();
      return { left, right, top, bottom };
    };
    return { cat: box(svg), tail: box(svg.querySelector("#kitty-tail")!), card: box(document.querySelector("main")!) };
  });
  // On the card's top edge, inside its right side.
  expect(cat.top).toBeLessThan(card.top);
  expect(cat.bottom).toBeGreaterThan(card.top);
  expect(cat.right).toBeLessThanOrEqual(card.right);
  expect(tail.right).toBeLessThanOrEqual(card.right);
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(line.top).toBeGreaterThanOrEqual(cat.bottom);
    expect(line.right).toBeLessThanOrEqual(tail.left);
  }
}

for (const [name, link, title, button] of [
  ["sign in", null, "Welcome back", "Sign in"],
  ["create account", "Create an account", "Join Kitty", "Create an account"],
  ["forgot password", "Forgot password?", "Forgot it?", "Email me a link"],
] as const) {
  test(`${name} has Kitty's words and fits a 320px screen`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await openSignIn(page);
    if (link) await page.getByRole("link", { name: link }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByRole("button", { name: button, exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await expectTitleClearOfTheTail(page);
  });
}

test("signing in again, with your email shown, fits a 320px screen", async ({ page }) => {
  await signIn(page, await createUser());
  await page.setViewportSize({ width: 320, height: 640 });
  await openSignIn(page, { prompt: "login" });
  await expect(page.locator("#kc-attempted-username")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("every box with an error is outlined in the error's colour", async ({ page }) => {
  await openSignIn(page);
  await page.getByRole("link", { name: "Create an account" }).click();
  await page.locator("#email").fill("bad");
  await page.getByRole("button", { name: "Create an account" }).click();
  await expect(page.getByText("Invalid email address.")).toBeVisible();
  const groups = await page.locator(".pf-v5-c-form__group:has(.pf-m-error)").evaluateAll((all) =>
    all.map((group) => ({
      error: getComputedStyle(group.querySelector(".pf-v5-c-helper-text__item-text")!).color,
      outline: getComputedStyle(group.querySelector(".pf-v5-c-form-control")!).borderTopColor,
    })),
  );
  expect(groups.length).toBeGreaterThan(1);
  for (const { error, outline } of groups) expect(outline).toBe(error);
});

test("a long error title stays clear of the tail", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/auth/realms/kitty/protocol/openid-connect/auth?client_id=nobody");
  await page.locator("#kc-page-title").evaluate((h) => (h.textContent = "We are sorry, something unexpected went wrong here"));
  await expectTitleClearOfTheTail(page);
});

/** The cat's pose is the body's data-cat; none means calm. */
const cat = (page: Page) => page.locator("body");

test("the cat follows the email, hides for the password and peeks when it is shown", async ({ page }) => {
  await openSignIn(page);
  const look = () => page.locator("#kitty-eyes").evaluate((e) => parseFloat(getComputedStyle(e).getPropertyValue("--look")));
  await page.locator("#username").pressSequentially("a");
  const start = await look();
  await page.locator("#username").pressSequentially("bcdefgh@kitty.test");
  expect(await look()).toBeGreaterThan(start);
  await page.locator("#password").click();
  await expect(cat(page)).toHaveAttribute("data-cat", "cover");
  await page.getByRole("button", { name: "Show password" }).click();
  await expect(cat(page)).toHaveAttribute("data-cat", "peek");
  await page.locator("#username").click();
  await expect(cat(page)).not.toHaveAttribute("data-cat", /./);
});

test("a wrong password worries the cat until you type", async ({ page }) => {
  await openSignIn(page);
  await page.locator("#username").fill("nobody@kitty.test");
  await page.locator("#password").fill("wrong");
  await page.locator("#kc-login").click();
  await expect(page.getByText("That email and password don't match. Try again.")).toBeVisible();
  await expect(cat(page)).toHaveAttribute("data-cat", "worried");
  await page.locator("#username").press("End");
  await page.locator("#username").pressSequentially("x");
  await expect(cat(page)).not.toHaveAttribute("data-cat", /./);
});

test("a password manager can fill and submit without selecting a box", async ({ page }) => {
  const person = await createUser();
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in or create an account" }).click();
  await page.waitForURL(/\/auth\/realms\/kitty\//);
  await page.evaluate(([email, password]) => {
    for (const [id, v] of [["username", email], ["password", password]] as const) {
      const box = document.getElementById(id) as HTMLInputElement;
      box.value = v!;
      box.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }, [person.email, person.password]);
  await page.locator("#kc-login").click();
  await expect(page.getByRole("heading", { name: "Your groups" })).toBeVisible();
});

test("the form still works with scripts blocked", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await openSignIn(page);
  await page.locator("#username").fill("nobody@kitty.test");
  await page.locator("#password").fill("wrong");
  await page.locator("#kc-login").click();
  await expect(page.getByText("That email and password don't match. Try again.")).toBeVisible();
  await context.close();
});
