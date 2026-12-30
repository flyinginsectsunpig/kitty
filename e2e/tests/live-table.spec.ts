import { type Page, expect, test } from "@playwright/test";
import { expectHero, groupWithTwo } from "../support/group";
import { zar } from "../support/money";
import { literal } from "../support/plans";

const ITEMS = [
  { name: "Burger", price: "120.00" },
  { name: "Salad", price: "80.00" },
  { name: "Chips", price: "40.00" },
];

/** The item row on the live claims list ("Live claims" for the host, the claim list for everyone else). */
const itemRow = (page: Page, name: string) =>
  page.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) }).filter({ has: page.getByRole("button") });

test("two phones claim items live and the confirmed bill splits them", async ({ browser }) => {
  const { thandi, sipho, groupId, close } = await groupWithTwo(browser, "Dinner");
  const t = thandi.person.displayName;
  const s = sipho.person.displayName;

  // Thandi starts the bill (she's paying) and enters the items and a R24 tip.
  await thandi.page.goto(`/groups/${groupId}/table/new`);
  await thandi.page.getByLabel("Where are you?").fill("Friday dinner");
  await thandi.page.getByRole("button", { name: "Start" }).click();
  await thandi.page.waitForURL(/\/table\/[0-9a-f-]{36}$/);
  const sessionId = /\/table\/([0-9a-f-]{36})$/.exec(thandi.page.url())![1]!;
  const itemInputs = thandi.page.getByLabel("Item", { exact: true });
  for (const [i, item] of ITEMS.entries()) {
    if ((await itemInputs.count()) <= i) await thandi.page.getByRole("button", { name: "Add item" }).click();
    await itemInputs.nth(i).fill(item.name);
    await thandi.page.getByLabel("Price", { exact: true }).nth(i).fill(item.price);
  }
  await thandi.page.getByRole("button", { name: "Save items" }).click();
  await expect(thandi.page.getByRole("button", { name: "Items saved" })).toBeVisible();
  await thandi.page.getByLabel("Tip as").selectOption("amount");
  await thandi.page.getByLabel("Tip", { exact: true }).fill("24.00");
  await thandi.page.getByRole("button", { name: "Set tip" }).click();
  // Found by this test: the join link once pushed the host's page wider than the phone, so taps landed on the wrong
  // element. Nothing on the page may be wider than the screen.
  // (A phone widens its layout to fit wide content, so compare with the screen's width, not window.innerWidth.)
  const screenWidth = thandi.page.viewportSize()!.width;
  expect(await thandi.page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(screenWidth);

  // Sipho opens the same bill on his phone.
  await sipho.page.goto(`/t/${sessionId}?g=${groupId}`);
  await expect(itemRow(sipho.page, "Chips")).toBeVisible();

  // Each claim shows up on the other phone live: no reload or navigation on the watching page.
  await itemRow(sipho.page, "Salad").getByRole("button").click();
  await expect(itemRow(thandi.page, "Salad").getByTitle(s)).toBeVisible();
  await itemRow(thandi.page, "Burger").getByRole("button").click();
  await expect(itemRow(sipho.page, "Burger").getByTitle(t)).toBeVisible();
  // Chips stays unclaimed: shared between everyone who claimed something.
  await expect(itemRow(thandi.page, "Chips")).toContainText("Nobody yet");

  // Burger R120 (Thandi), Salad R80 (Sipho), Chips R40 unclaimed → R20 each: Thandi R140, Sipho R100.
  // The R24 tip goes in proportion (140:100): Thandi R14, Sipho R10. So Thandi R154, Sipho R110.
  const previewRow = (who: string) => thandi.page.getByRole("listitem").filter({ has: thandi.page.getByText(who, { exact: true }) });
  await expect(previewRow("You")).toContainText(zar(15400));
  await expect(previewRow(s)).toContainText(zar(11000));

  // Only a locked bill whose split was checked can be confirmed.
  const review = thandi.page.getByRole("button", { name: "Lock and review the split" });
  const confirm = thandi.page.getByRole("button", { name: "Confirm and split" });
  await expect(confirm).toHaveCount(0);
  await review.click();
  await expect(thandi.page.getByRole("heading", { name: "Check the split" })).toBeVisible();
  await expect(previewRow("You")).toContainText(zar(15400));
  await expect(previewRow(s)).toContainText(zar(11000));
  await expect(confirm).toBeEnabled();

  // Sipho had half the burger, so Thandi unlocks the bill: the split she checked is gone, and the new one is checked.
  await thandi.page.getByRole("button", { name: "Unlock" }).click();
  await expect(review).toBeVisible();
  await expect(confirm).toHaveCount(0);
  await itemRow(sipho.page, "Burger").getByRole("button").click();
  await expect(itemRow(thandi.page, "Burger").getByTitle(s)).toBeVisible();
  await review.click();
  await expect(thandi.page.getByRole("heading", { name: "Check the split" })).toBeVisible();

  // Burger R60 each, Salad R80 (Sipho), Chips R20 each: Thandi R80, Sipho R160. With the tip (R8 and R16), R88 and R176.
  await expect(previewRow("You")).toContainText(zar(8800));
  await expect(previewRow(s)).toContainText(zar(17600));
  await confirm.click();

  // Confirming lands on the group: the bill is now an expense of R264 that Thandi paid, her share R88 as she checked it.
  await thandi.page.waitForURL(new RegExp(`/groups/${groupId}$`));
  const expense = thandi.page.getByRole("link").filter({ hasText: "Friday dinner" });
  await expect(expense).toContainText(new RegExp(`You paid ${zar(26400).source}`));
  await expect(expense).toContainText(new RegExp(`Your share ${zar(8800).source}`));

  // And Sipho owes Thandi his R176, on both phones.
  await expectHero(thandi.page, groupId, "You're owed", zar(17600), `from ${s}`);
  await expectHero(sipho.page, groupId, `You owe ${t}`, zar(17600));

  // Sipho's copy of the bill is the expense too: R264 that Thandi paid, his share R176.
  await sipho.page.goto(`/groups/${groupId}`);
  const his = sipho.page.getByRole("link").filter({ hasText: "Friday dinner" });
  await expect(his).toContainText(new RegExp(`${literal(t)} paid ${zar(26400).source}`));
  await expect(his).toContainText(new RegExp(`Your share ${zar(17600).source}`));
  await close();
});
