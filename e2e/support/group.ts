import { randomBytes } from "node:crypto";
import { type Browser, type Page, expect } from "@playwright/test";
import { type Actor, twoPeople } from "./people";

/** Creates a group from the groups page and returns its id (taken from the URL Kitty lands on). */
export async function createGroup(page: Page, name: string): Promise<string> {
  await page.goto("/groups");
  await page.getByRole("link", { name: "New group" }).click();
  await page.getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Create group" }).click();
  await page.waitForURL(/\/groups\/[0-9a-f-]{36}/);
  return /\/groups\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

/** The one-time invite link from the members page. */
export async function inviteLink(page: Page, groupId: string): Promise<string> {
  await page.goto(`/groups/${groupId}/members`);
  await page.getByRole("button", { name: "Create invite link" }).click();
  await expect(page.getByText("Invite link ready")).toBeVisible();
  return (await page.locator("code", { hasText: "/invite/" }).innerText()).trim();
}

export async function acceptInvite(page: Page, link: string): Promise<void> {
  await page.goto(link);
  await page.getByRole("button", { name: "Join group" }).click();
  await page.waitForURL(/\/groups\/[0-9a-f-]{36}/);
}

export const groupName = (what: string) => `${what} ${randomBytes(3).toString("hex")}`;

/** Thandi's group with Sipho in it: the starting point for the money journeys. */
export async function groupWithTwo(browser: Browser, what = "Braai"): Promise<{
  thandi: Actor; sipho: Actor; groupId: string; close(): Promise<void>;
}> {
  const people = await twoPeople(browser);
  const groupId = await createGroup(people.thandi.page, groupName(what));
  await acceptInvite(people.sipho.page, await inviteLink(people.thandi.page, groupId));
  return { ...people, groupId };
}

/** The group page's balance line for "You" or a member's display name, e.g. "owes R 150,00" or "settled". */
export async function expectBalance(page: Page, groupId: string, who: string, status: RegExp): Promise<void> {
  await page.goto(`/groups/${groupId}`); // always fresh: the group page is rendered on the server
  const row = page.getByRole("listitem").filter({ has: page.getByText(who, { exact: true }) });
  await expect(row).toContainText(status);
}

/** The group page's hero balance ("You're owed R 150,00", "You owe Thandi R 150,00", "Everyone's square"), from a fresh load. */
export async function expectHero(page: Page, groupId: string, ...parts: (string | RegExp)[]): Promise<void> {
  await page.goto(`/groups/${groupId}`); // always fresh: the group page is rendered on the server
  const main = page.getByRole("main");
  for (const part of parts) await expect(main).toContainText(part);
}

/** Adds an expense through the form: equal is the default split, so everyone in the group shares it, paid by whoever is signed in. */
export async function addEqualExpense(page: Page, groupId: string, description: string, amount: string): Promise<void> {
  await page.goto(`/groups/${groupId}/expenses/new`);
  await page.getByLabel("What was it for?").fill(description);
  await page.getByLabel("Amount", { exact: true }).fill(amount);
  await page.getByRole("button", { name: /^Save expense/ }).click();
  await page.waitForURL(new RegExp(`/groups/${groupId}$`));
}
