import { expect, test } from "@playwright/test";
import { addEqualExpense, expectBalance, groupWithTwo } from "../support/group";
import { zar } from "../support/money";

test("an equal split and a payment settle the group for both people", async ({ browser }) => {
  const { thandi, sipho, groupId, close } = await groupWithTwo(browser);
  const t = thandi.person.displayName;
  const s = sipho.person.displayName;

  await addEqualExpense(thandi.page, groupId, "Dinner", "300.00");

  // R300 split equally: Sipho owes Thandi R150, seen the same way from both phones.
  const owes150 = new RegExp(`owes ${zar(15000).source}`);
  const getsBack150 = new RegExp(`gets back ${zar(15000).source}`);
  await expectBalance(thandi.page, groupId, "You", getsBack150);
  await expectBalance(thandi.page, groupId, s, owes150);
  await expectBalance(sipho.page, groupId, "You", owes150);
  await expectBalance(sipho.page, groupId, t, getsBack150);

  // Sipho pays Thandi back and records it.
  await sipho.page.goto(`/groups/${groupId}/settle`);
  const transfer = sipho.page.getByRole("listitem").filter({ hasText: /pay/ }).filter({ hasText: zar(15000) });
  await expect(transfer).toContainText(t);
  await transfer.getByRole("button", { name: "Mark as paid" }).click();
  await expect(transfer).toHaveCount(0); // saved: nothing left for Sipho to pay

  for (const page of [thandi.page, sipho.page]) {
    await page.goto(`/groups/${groupId}`);
    await expectBalance(page, groupId, "You", /settled/);
  }
  await close();
});
