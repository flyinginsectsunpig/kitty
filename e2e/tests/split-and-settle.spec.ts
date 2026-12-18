import { expect, test } from "@playwright/test";
import { addEqualExpense, expectHero, groupWithTwo } from "../support/group";
import { zar } from "../support/money";

test("an equal split and a payment settle the group for both people", async ({ browser }) => {
  const { thandi, sipho, groupId, close } = await groupWithTwo(browser);
  const t = thandi.person.displayName;
  const s = sipho.person.displayName;

  await addEqualExpense(thandi.page, groupId, "Dinner", "300.00");

  // R300 split equally: Sipho owes Thandi R150, seen the same way from both phones' hero balance.
  await expectHero(thandi.page, groupId, "You're owed", zar(15000), `from ${s}`);
  await expectHero(sipho.page, groupId, `You owe ${t}`, zar(15000));

  // Sipho pays Thandi back and records it.
  await sipho.page.goto(`/groups/${groupId}/settle`);
  const transfer = sipho.page.getByRole("listitem").filter({ hasText: /pay/ }).filter({ hasText: zar(15000) });
  await expect(transfer).toContainText(t);
  await transfer.getByRole("button", { name: "Mark as paid" }).click();
  await expect(transfer).toHaveCount(0); // saved: nothing left for Sipho to pay

  // Settled for both: the group is square from either phone.
  await expectHero(thandi.page, groupId, /square/i);
  await expectHero(sipho.page, groupId, /square/i);
  await close();
});
