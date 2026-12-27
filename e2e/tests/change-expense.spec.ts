import { expect, test } from "@playwright/test";
import { addEqualExpense, expectHero, groupWithTwo } from "../support/group";
import { zar } from "../support/money";
import { literal } from "../support/plans";

test("editing and deleting an expense updates both people's balance", async ({ browser }) => {
  const { thandi, sipho, groupId, close } = await groupWithTwo(browser, "Road trip");
  const t = thandi.person.displayName;
  const s = sipho.person.displayName;
  // The hero's label and its amount together: the expense list says "Your share" with the same figure.
  const siphoOwes = async (minor: number) => {
    await expectHero(sipho.page, groupId, new RegExp(`You owe ${literal(t)}${zar(minor).source}`));
    await expectHero(thandi.page, groupId, new RegExp(`You're owed${zar(minor).source}`), `from ${s}`);
  };

  await addEqualExpense(thandi.page, groupId, "Petrol", "200.00");
  await siphoOwes(10000);

  // Thandi corrects the amount: R260 split equally, so Sipho now owes R130.
  await thandi.page.goto(`/groups/${groupId}`);
  await thandi.page.getByRole("link").filter({ hasText: "Petrol" }).click();
  await thandi.page.getByLabel("Amount", { exact: true }).fill("260.00");
  await thandi.page.getByRole("button", { name: /^Save changes/ }).click();
  await thandi.page.waitForURL(new RegExp(`/groups/${groupId}$`));
  await siphoOwes(13000);

  // Then deletes it, which asks first: nothing is owed on either phone.
  await thandi.page.getByRole("link").filter({ hasText: "Petrol" }).click();
  await thandi.page.getByRole("button", { name: "Delete expense" }).click();
  await thandi.page.getByRole("group", { name: "Delete this expense?" }).getByRole("button", { name: "Delete expense" }).click();
  await thandi.page.waitForURL(new RegExp(`/groups/${groupId}$`));
  await expect(thandi.page.getByRole("link").filter({ hasText: "Petrol" })).toHaveCount(0);
  // It was the group's only expense, so the balances are empty rather than "settled".
  for (const page of [thandi.page, sipho.page]) {
    await expectHero(page, groupId, "Nothing to split yet");
    await expect(page.getByText("Nothing to settle yet.")).toBeVisible();
  }
  await close();
});
