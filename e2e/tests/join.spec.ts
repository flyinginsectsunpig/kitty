import { expect, test } from "@playwright/test";
import { acceptInvite, createGroup, groupName, inviteLink } from "../support/group";
import { twoPeople } from "../support/people";

test("Sipho joins Thandi's group from her invite link", async ({ browser }) => {
  const { thandi, sipho, close } = await twoPeople(browser);
  const name = groupName("Braai");

  const groupId = await createGroup(thandi.page, name);
  const link = await inviteLink(thandi.page, groupId);
  expect(link).toMatch(/^http:\/\/kitty\.localhost\/invite\//);

  await acceptInvite(sipho.page, link);

  // Both see the same group with both people in it.
  for (const { page } of [thandi, sipho]) {
    await page.goto(`/groups/${groupId}/members`);
    await expect(page.getByText(name).first()).toBeVisible();
    await expect(page.getByText(thandi.person.displayName)).toBeVisible();
    await expect(page.getByText(sipho.person.displayName)).toBeVisible();
  }
  // And Sipho's groups page lists it.
  await sipho.page.goto("/groups");
  await expect(sipho.page.getByRole("link", { name: new RegExp(name) })).toBeVisible();
  await close();
});
