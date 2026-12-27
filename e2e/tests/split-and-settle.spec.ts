import { type Page, expect, test } from "@playwright/test";
import { addEqualExpense, expectHero, groupWithTwo } from "../support/group";
import { zar } from "../support/money";

/** A payment still to make on the settle page, by its card's heading ("You pay Thandi"), never the Paid list under it. */
const toPay = (page: Page, heading: string) => page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: heading, exact: true }) });

/** One recorded payment in the settle page's Paid list ("You paid Thandi R 150,00 · 22 Dec"). */
const paidRow = (page: Page, from: string, to: string, minor: number) =>
  page.getByRole("listitem").filter({ hasText: new RegExp(`^${from} paid ${to} ${zar(minor).source}`) });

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
  const transfer = toPay(sipho.page, `You pay ${t}`);
  await expect(transfer).toContainText(zar(15000));
  await transfer.getByRole("button", { name: "Mark as paid" }).click();
  await expect(transfer).toHaveCount(0); // saved: nothing left for Sipho to pay
  await expect(paidRow(sipho.page, "You", t, 15000)).toBeVisible();

  // Settled for both: the group is square from either phone, and Thandi sees who paid her.
  await expectHero(thandi.page, groupId, /square/i);
  await expectHero(sipho.page, groupId, /square/i);
  await thandi.page.goto(`/groups/${groupId}/settle`);
  await expect(thandi.page.getByText("All square")).toBeVisible();
  await expect(paidRow(thandi.page, s, "you", 15000)).toBeVisible();
  await close();
});

test("a payment recorded by mistake can be deleted, and the debt comes back for both people", async ({ browser }) => {
  const { thandi, sipho, groupId, close } = await groupWithTwo(browser, "Taxi");
  const t = thandi.person.displayName;
  const s = sipho.person.displayName;

  await addEqualExpense(thandi.page, groupId, "Airport taxi", "200.00");
  await sipho.page.goto(`/groups/${groupId}/settle`);
  await toPay(sipho.page, `You pay ${t}`).getByRole("button", { name: "Mark as paid" }).click();
  const row = paidRow(sipho.page, "You", t, 10000);
  await expect(row).toBeVisible();
  await expectHero(sipho.page, groupId, /square/i);

  // Delete asks first. Esc keeps the payment, and the focus goes back to Delete.
  await sipho.page.goto(`/groups/${groupId}/settle`);
  const remove = row.getByRole("button", { name: /^Delete payment: You paid/ });
  await remove.click();
  const ask = row.getByRole("group", { name: "Delete this payment? Its items go back on the list." });
  await expect(ask.getByRole("button", { name: "Keep it" })).toBeFocused();
  await sipho.page.keyboard.press("Escape");
  await expect(ask).toHaveCount(0);
  await expect(remove).toBeFocused();

  await remove.click();
  await ask.getByRole("button", { name: "Delete payment", exact: true }).click();
  await expect(row).toHaveCount(0);
  await expect(toPay(sipho.page, `You pay ${t}`)).toContainText(zar(10000));

  // The R100 is owed again, from both phones.
  await expectHero(sipho.page, groupId, `You owe ${t}`, zar(10000));
  await expectHero(thandi.page, groupId, "You're owed", zar(10000), `from ${s}`);
  await close();
});
