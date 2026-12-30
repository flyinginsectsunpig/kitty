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

/**
 * From now on this page's re-fetches of the bill wait until `release`, before they reach the server: it stays on the bill
 * it has. Returns once one is waiting. The page has one on its way at a time, so no earlier one can still be answered.
 */
async function holdRefreshes(page: Page): Promise<{ release(): void }> {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let held = 0;
  await page.route(/\/t\/[0-9a-f-]{36}\/state(\?|$)/, async (route) => {
    held++;
    await released;
    await route.continue();
  });
  await expect.poll(() => held, { message: "a re-fetch of the bill is held" }).toBeGreaterThan(0);
  return { release };
}

test("a split that changed on the host's other screen is refused until they check it again", async ({ browser }) => {
  const { thandi, sipho, groupId, close } = await groupWithTwo(browser, "Dinner");
  try {
    const t = thandi.person.displayName;
    const s = sipho.person.displayName;
    const review = (page: Page) => page.getByRole("button", { name: "Lock and review the split" });
    const confirm = (page: Page) => page.getByRole("button", { name: "Confirm and split" });
    const checking = (page: Page) => page.getByRole("heading", { name: "Check the split" });
    const previewRow = (page: Page, who: string) => page.getByRole("listitem").filter({ has: page.getByText(who, { exact: true }) });
    // A snapshot request starts after hydration, when the claim and unlock buttons can handle taps.
    const openTable = async (page: Page, url: string) => {
      const ready = page.waitForResponse((r) => r.url().includes("/t/" + sessionId + "/state") && r.ok());
      await page.goto(url);
      await ready;
    };

    // One burger of R120, and only Thandi has tapped it.
    await thandi.page.goto(`/groups/${groupId}/table/new`);
    await thandi.page.getByLabel("Where are you?").fill("Friday dinner");
    await thandi.page.getByRole("button", { name: "Start" }).click();
    await thandi.page.waitForURL(/\/table\/[0-9a-f-]{36}$/);
    const tableUrl = thandi.page.url();
    const sessionId = /\/table\/([0-9a-f-]{36})$/.exec(tableUrl)![1]!;
    await thandi.page.getByRole("button", { name: "Add item" }).click();
    await thandi.page.getByLabel("Item", { exact: true }).fill("Burger");
    await thandi.page.getByLabel("Price", { exact: true }).fill("120.00");
    await thandi.page.getByRole("button", { name: "Save items" }).click();
    await expect(thandi.page.getByRole("button", { name: "Items saved" })).toBeVisible();
    await itemRow(thandi.page, "Burger").getByRole("button").click();
    await expect(itemRow(thandi.page, "Burger").getByTitle(t)).toBeVisible();
    await openTable(sipho.page, `/t/${sessionId}?g=${groupId}`);

    // Thandi locks the bill and checks the split: all R120 is hers. From here this screen hears nothing new.
    await review(thandi.page).click();
    await expect(checking(thandi.page)).toBeVisible();
    await expect(previewRow(thandi.page, "You")).toContainText(zar(12000));
    const refreshes = await holdRefreshes(thandi.page);

    // On her other screen she unlocks it, Sipho taps the burger too, and she locks it again: R60 each.
    const second = await thandi.page.context().newPage();
    await openTable(second, tableUrl);
    await second.getByRole("button", { name: "Unlock" }).click();
    await expect(review(second)).toBeVisible();
    await itemRow(sipho.page, "Burger").getByRole("button").click();
    await expect(itemRow(second, "Burger").getByTitle(s)).toBeVisible();
    await review(second).click();
    await expect(checking(second)).toBeVisible();
    await expect(previewRow(second, "You")).toContainText(zar(6000));
    await expect(previewRow(second, s)).toContainText(zar(6000));

    // The first screen still offers the split she checked there. The bill is locked again, so only its version is wrong.
    await expect(previewRow(thandi.page, "You")).toContainText(zar(12000));
    await expect(previewRow(thandi.page, s)).toHaveCount(0);
    await confirm(thandi.page).click();
    // By its text: Next's route announcer is an alert too.
    const refused = thandi.page.getByText("The split changed. Check the new amounts before you confirm.");
    await expect(refused).toBeVisible();
    await expect(confirm(thandi.page)).toHaveCount(0);
    await expect(thandi.page).toHaveURL(tableUrl);

    // Nothing was saved: Sipho's group has no expense, and the bill is still being split.
    await sipho.page.goto(`/groups/${groupId}`);
    await expect(sipho.page.getByText("No expenses yet. Add the first one above.")).toBeVisible();
    await expect(sipho.page.getByRole("link").filter({ hasText: "Friday dinner" })).toContainText("locked");

    // Her first screen catches up, but the new split still has to be checked before it can be confirmed.
    refreshes.release();
    await expect(previewRow(thandi.page, "You")).toContainText(zar(6000));
    await expect(previewRow(thandi.page, s)).toContainText(zar(6000));
    await expect(confirm(thandi.page)).toHaveCount(0);
    await thandi.page.getByRole("button", { name: "Review the split", exact: true }).click();
    await expect(checking(thandi.page)).toBeVisible();
    await expect(refused).toHaveCount(0);
    await expect(previewRow(thandi.page, "You")).toContainText(zar(6000));
    await expect(previewRow(thandi.page, s)).toContainText(zar(6000));
    await confirm(thandi.page).click();

    // Exactly that split is saved, once, and her other screen says so.
    await thandi.page.waitForURL(new RegExp(`/groups/${groupId}$`));
    const expense = thandi.page.getByRole("link").filter({ hasText: "Friday dinner" });
    await expect(expense).toHaveCount(1);
    await expect(expense).toContainText(new RegExp(`You paid ${zar(12000).source}`));
    await expect(expense).toContainText(new RegExp(`Your share ${zar(6000).source}`));
    await expect(second.getByText("This bill has been split and added to the group.")).toBeVisible();
    await expectHero(thandi.page, groupId, "You're owed", zar(6000), `from ${s}`);
    await expectHero(sipho.page, groupId, `You owe ${t}`, zar(6000));
  } finally {
    await close(); // both of Thandi's screens, and anything still held
  }
});
