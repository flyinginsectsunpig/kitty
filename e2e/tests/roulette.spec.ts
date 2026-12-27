import { expect, test } from "@playwright/test";
import { addEqualExpense, groupWithTwo } from "../support/group";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("a weighted spin favours who owes, shows in both people's activity, and starts the bill", async ({ browser }) => {
  const { thandi, sipho, groupId, close } = await groupWithTwo(browser, "Dinner");
  const t = thandi.person.displayName;
  const s = sipho.person.displayName;

  // Thandi paid R200 for both, so Sipho owes R100: he's the biggest debtor (10 tickets), Thandi is owed (1).
  await addEqualExpense(thandi.page, groupId, "Petrol", "200.00");

  const page = thandi.page;
  await page.goto(`/groups/${groupId}`);
  await page.getByRole("link", { name: "Who pays?" }).click();
  await page.getByRole("radio", { name: /Weighted/ }).click();
  await expect(page.getByText(`${s} 10 tickets (91%)`)).toBeVisible();
  await expect(page.getByText("You 1 ticket (9%)")).toBeVisible();

  await page.getByRole("button", { name: "Spin" }).click();
  const result = page.getByTestId("spin-result");
  await expect(result).toHaveText(/^(You pay|.+ pays)\.$/, { timeout: 10_000 });
  const winner = (await result.innerText()) === "You pay." ? "You" : (await result.innerText()).replace(/ pays\.$/, "");

  // Everyone in the group sees the same spin.
  await sipho.page.goto(`/groups/${groupId}/activity`);
  await expect(sipho.page.getByText(new RegExp(`^Who pays\\? .+ pays\\. Spun by ${escape(t)}$`))).toBeVisible();

  // The bill starts with the winner as the payer.
  await page.getByRole("link", { name: /^Add the bill, paid by / }).click();
  await expect(page).toHaveURL(/\/expenses\/new\?payer=/);
  // Paid by is a row of radio buttons, one per person: only the winner's is picked.
  const paidBy = page.getByRole("radiogroup", { name: "Paid by" }).getByRole("radio", { checked: true });
  await expect(paidBy).toHaveCount(1);
  await expect(paidBy).toHaveAccessibleName(winner);
  await close();
});
