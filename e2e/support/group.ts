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
