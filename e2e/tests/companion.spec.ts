import { randomUUID } from "node:crypto";
import { type Page, devices, expect, test } from "@playwright/test";
import { type AppTable, appGroup, appInvite, appTable, appUser } from "../support/companion";
import { zar } from "../support/money";
import type { Person } from "../support/people";

// The website as it is by default: what a phone without the app needs, and nothing of anyone's groups (docs/web-retirement.md).

const itemRow = (page: Page, name: string) =>
  page.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) }).filter({ has: page.getByRole("button") });
/** The page has its bill and can handle taps: it only asks for this after hydration. Long enough for a first sign-in on a cold stack. */
const ready = (page: Page, table: AppTable) =>
  page.waitForResponse((r) => r.url().includes(`/t/${table.sessionId}/state`) && r.ok(), { timeout: 30_000 });
const openKitty = (page: Page) => page.getByRole("link", { name: "Open Kitty" });

async function signInToKeycloak(page: Page, person: Person): Promise<void> {
  await page.waitForURL(/\/auth\/realms\/kitty\//);
  await page.locator("#username").fill(person.email);
  await page.locator("#password").fill(person.password);
  await page.locator("#kc-login").click();
}

test("the front page opens the app or says where to get it, and its small print is there", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Split costs, not friendships." })).toBeVisible();
  await expect(openKitty(page)).toHaveAttribute("href", /^intent:\/\/groups#Intent;scheme=kitty;package=za\.kitty\.app;/);
  await expect(page.getByRole("link", { name: "Kitty's releases page" })).toHaveAttribute("href", "https://github.com/flyinginsectsunpig/kitty/releases");
  await expect(page.getByRole("button", { name: /sign in/i })).toHaveCount(0);
  for (const name of ["Privacy", "Terms", "Support"]) {
    await page.goto("/");
    await page.getByRole("link", { name, exact: true }).click();
    await expect(page.getByRole("heading", { name, exact: true, level: 1 })).toBeVisible();
  }
});

test("every public page fits a 320px screen", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  for (const path of ["/", "/open", "/sign-in", "/privacy", "/terms", "/support", `/invite/${"a".repeat(43)}?app=missing`, `/d/${"a".repeat(22)}`, `/t/${randomUUID()}?g=${randomUUID()}`]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(320);
  }
});

test("away from an Android phone, there's no button that can't work", async ({ browser }) => {
  const laptop = await browser.newContext({ ...devices["Desktop Chrome"] });
  const page = await laptop.newPage();
  await page.goto("/");
  await expect(page.getByText("Open this page on an Android phone")).toBeVisible();
  await expect(openKitty(page)).toHaveCount(0);
  await laptop.close();
});

test("an invite is handed to the app without being read or used", async ({ page, request }) => {
  const group = await appGroup(request);
  const token = await appInvite(group);

  await page.goto(`/invite/${token}`);
  await expect(page.getByRole("heading", { name: "You're invited to a group" })).toBeVisible();
  await expect(page.getByText(group.name)).toHaveCount(0);
  await expect(openKitty(page)).toHaveAttribute("href", new RegExp(`^intent://[^/]+/invite/${token}#Intent;scheme=https?;package=za\\.kitty\\.app;`));
  expect(await page.content()).not.toContain("kitty://");
  await expect(page.getByRole("button", { name: "Copy link" })).toBeVisible();

  // Where Chrome comes back to when the app isn't there.
  await page.goto(`/invite/${token}?app=missing`);
  await expect(page.getByText("Kitty didn't open. It may not be on this phone yet.")).toBeVisible();

  // Someone can still join with it in the app.
  const sipho = await appUser(request, "Sipho");
  const joined = await sipho.call<{ id: string }>("POST", `/invites/${token}/accept`);
  expect(joined.id).toBe(group.id);
});

test("an assistant's draft is handed to the app", async ({ page }) => {
  const id = "e2e_draft-that-is-private";
  await page.goto(`/d/${id}`);
  await expect(page.getByRole("heading", { name: "Your draft is ready" })).toBeVisible();
  await expect(openKitty(page)).toHaveAttribute("href", new RegExp(`^intent://[^/]+/d/${id}#Intent;scheme=https?;package=za\\.kitty\\.app;`));
});

test("old addresses, like the ones in emails, end up somewhere useful", async ({ page }) => {
  const groupId = randomUUID();
  await page.goto(`/groups/${groupId}/settle`);
  await expect(page).toHaveURL(new RegExp(`/open\\?group=${groupId}$`));
  await expect(page.getByRole("heading", { name: "This group is in the app" })).toBeVisible();
  await expect(openKitty(page)).toHaveAttribute("href", new RegExp(`^intent://groups/${groupId}#Intent;scheme=kitty;package=za\\.kitty\\.app;`));

  for (const old of ["/plans", "/settings/notifications"]) {
    await page.goto(old);
    await expect(page.getByRole("heading", { name: "Split costs, not friendships." })).toBeVisible();
  }
  expect((await page.goto("/dev/table"))?.status()).toBe(404);
});

test("members' documents and old actions are refused", async ({ request }) => {
  const documents = `/web-api/groups/${randomUUID()}/documents/payment/${randomUUID()}`;
  expect((await request.get(documents, { headers: { "X-Kitty-Documents": "1" } })).status()).toBe(403);
  expect((await request.delete(documents)).status()).toBe(403);
  for (const path of ["/", "/open", `/invite/${"a".repeat(43)}`, `/groups/${randomUUID()}`, "/plans"]) {
    const forged = await request.post(path, { headers: { "Next-Action": "0".repeat(42), "Content-Type": "text/plain;charset=UTF-8" }, data: "[]" });
    expect(forged.status(), path).toBe(405);
    expect(await forged.json()).toEqual({ code: "web_retired" });
  }
});

test("the app's link check is still answered by its own route", async ({ request }) => {
  // 404 until ANDROID_CERT_SHA256 is set, but never the site's 404 page.
  const links = await request.get("/.well-known/assetlinks.json");
  expect([200, 404]).toContain(links.status());
  expect(links.headers()["content-type"] ?? "").not.toContain("text/html");
});

test("a guest scans the QR code and a member signs in, and each sees the other's taps live", async ({ browser, request }) => {
  const group = await appGroup(request, "Dinner");
  const table = await appTable(group, "Friday dinner", [{ name: "Burger", minor: 12000 }, { name: "Salad", minor: 8000 }]);
  const thandi = group.host.person;
  const phones = await Promise.all([browser.newContext(), browser.newContext()]);
  const [guest, member] = (await Promise.all(phones.map((phone) => phone.newPage()))) as [Page, Page];
  try {
    // Zoe has no account: a name is enough.
    await guest.goto(table.link);
    await expect(guest.getByRole("heading", { name: "Join the table" })).toBeVisible();
    await expect(guest.getByText("Friday dinner")).toHaveCount(0);
    await guest.getByLabel("Your name").fill("Zoe");
    const guestReady = ready(guest, table);
    await guest.getByRole("button", { name: "Join as a guest" }).click();
    await expect(guest.getByRole("heading", { name: "Friday dinner" })).toBeVisible();
    await guestReady;

    // Thandi is in the group, so she signs in and claims as herself.
    await member.goto(table.link);
    const memberReady = ready(member, table);
    await member.getByRole("button", { name: "Sign in" }).click();
    await signInToKeycloak(member, thandi);
    await expect(member.getByText(`Claiming as ${thandi.displayName}.`)).toBeVisible();
    // A late polling response must never restore the session cookie after sign-out.
    const state = await memberReady;
    expect((await state.headerValues("set-cookie")).some((h) => h.includes("authjs.session-token"))).toBe(false);

    // Neither page is reloaded from here on.
    await itemRow(guest, "Salad").getByRole("button").click();
    await expect(itemRow(guest, "Salad").getByRole("button")).toHaveAttribute("aria-pressed", "true");
    await expect(itemRow(member, "Salad").getByTitle("Zoe")).toBeVisible();
    await itemRow(member, "Burger").getByRole("button").click();
    await expect(itemRow(guest, "Burger").getByTitle(thandi.displayName)).toBeVisible();
    await expect(guest.getByText("Your share so far").locator("..")).toContainText(zar(8000));

    // The host locks the bill in the app, and both phones hear about it.
    await table.lock();
    for (const page of [guest, member]) await expect(page.getByText("The host has locked the bill and is about to confirm it.")).toBeVisible();

    // Signing in was for this table only: the rest of the website is no more hers than anyone's.
    await member.goto(`/groups/${group.id}`);
    await expect(member.getByRole("heading", { name: "This group is in the app" })).toBeVisible();
    await expect(member.getByText(group.name)).toHaveCount(0);

    // She can leave this phone signed out.
    await member.goto(table.link);
    await member.getByRole("button", { name: "Sign out" }).click();
    await expect(member.getByRole("heading", { name: "Split costs, not friendships." })).toBeVisible();
    await member.goto(table.link);
    await expect(member.getByRole("heading", { name: "Join the table" })).toBeVisible();

    await table.cancel();
    await guest.goto(table.link);
    await expect(guest.getByRole("heading", { name: "This bill is closed" })).toBeVisible();
  } finally {
    await Promise.all(phones.map((phone) => phone.close()));
  }
});

test("a sign-in that's given up on leads back to the table", async ({ page, request }) => {
  const table = await appTable(await appGroup(request), "Lunch", [{ name: "Pie", minor: 5000 }]);
  await page.goto(table.link);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/auth\/realms\/kitty\//);

  // What Keycloak sends back when someone says no.
  await page.goto("/api/auth/callback/keycloak?error=access_denied");
  await expect(page.getByRole("heading", { name: "You're not signed in" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await page.getByRole("link", { name: "Back to the table" }).click();
  await expect(page.getByRole("heading", { name: "Join the table" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Join as a guest" })).toBeVisible();
});

test("someone signed in who isn't in the group can still join as a guest", async ({ page, request }) => {
  const table = await appTable(await appGroup(request), "Lunch", [{ name: "Pie", minor: 5000 }]);
  const { person } = await appUser(request, "Sipho");
  await page.goto(table.link);
  await page.getByRole("button", { name: "Sign in" }).click();
  await signInToKeycloak(page, person);
  await expect(page.getByText(`${person.displayName} can't open this bill as a member of its group.`)).toBeVisible();
  await page.getByLabel("Your name").fill("Sipho");
  await page.getByRole("button", { name: "Join as a guest" }).click();
  await expect(page.getByRole("heading", { name: "Lunch" })).toBeVisible();
});
