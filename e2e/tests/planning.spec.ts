import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { expectHero, groupWithTwo } from "../support/group";
import { zar } from "../support/money";
import { openPlanBoard } from "../support/plans";

// The plan board from before: a group's Plans tab keeps it under More plan tools, for bills, budgets and receipts recorded
// the old way. The plans as they're started today are in plan-journeys.spec.ts.

// A 1x1 transparent PNG: the smallest file the document scanner will accept.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

// A bill's folder as the browser lists it: /web-api/groups/{group}/documents/bill/{bill}.
const folderPath = /^\/web-api\/groups\/([0-9a-f-]{36})\/documents\/bill\/([0-9a-f-]{36})$/;

test("plan board: adding a bill and paying it in parts tracks what's left, without creating debt", async ({ browser }) => {
  const { thandi, sipho, groupId, close } = await groupWithTwo(browser, "Flatmates");
  const page = thandi.page;

  // The Plans tab, then Plan board, is how a member actually gets to it.
  await openPlanBoard(page, groupId);
  await expect(page.getByRole("heading", { name: "Plan together" })).toBeVisible();

  await page.getByRole("button", { name: "Add bill" }).click();
  await page.getByLabel("Name").fill("Internet");
  await page.getByLabel("Amount · ZAR").fill("1000");
  await page.getByRole("button", { name: "Confirm" }).click();

  const bill = page.locator("article").filter({ hasText: "Internet" });
  await expect(bill).toContainText(new RegExp(`${zar(0).source} paid · ${zar(100000).source} left`));

  await bill.getByRole("button", { name: "Record payment" }).click();
  await page.getByLabel("Amount · ZAR").fill("400");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(bill).toContainText(new RegExp(`${zar(40000).source} paid · ${zar(60000).source} left`));

  await bill.getByRole("button", { name: "Record payment" }).click();
  await page.getByLabel("Amount · ZAR").fill("600");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(bill).toContainText(new RegExp(`${zar(100000).source} paid · Closed`));

  // Recording money already paid to a supplier never adds member debt.
  await expectHero(thandi.page, groupId, /Everyone.s square/i);
  await expectHero(sipho.page, groupId, /Everyone.s square/i);
  await close();
});

test("a shared budget tracks a paid bill and an ordinary purchase, and the overrun doesn't create debt", async ({ browser }) => {
  const { thandi, sipho, groupId, close } = await groupWithTwo(browser, "Household");
  const page = thandi.page;
  const s = sipho.person.displayName;

  await openPlanBoard(page, groupId);
  await page.getByRole("button", { name: "Budgets" }).click();
  await page.getByRole("button", { name: "Set budget" }).click();
  await page.getByLabel("Name").fill("Utilities");
  await page.getByLabel("Category").selectOption("utilities");
  await page.getByLabel("Amount · ZAR").fill("4000");
  await page.getByRole("button", { name: "Confirm" }).click();

  const budget = page.locator("article").filter({ hasText: "Utilities" });
  await expect(budget).toBeVisible();

  await page.getByRole("button", { name: "Upcoming" }).click();
  await page.getByRole("button", { name: "Add bill" }).click();
  await page.getByLabel("Name").fill("Electricity");
  await page.getByLabel("Category").selectOption("utilities");
  await page.getByLabel("Amount · ZAR").fill("2650");
  await page.getByRole("button", { name: "Confirm" }).click();

  const bill = page.locator("article").filter({ hasText: "Electricity" });
  await expect(bill).toBeVisible();

  // Sipho claims the bill on his own phone; claiming doesn't gate who can pay it.
  await openPlanBoard(sipho.page, groupId);
  const sipsBill = sipho.page.locator("article").filter({ hasText: "Electricity" });
  await sipsBill.getByRole("button", { name: "I’ll handle it" }).click();
  await sipho.page.getByRole("button", { name: "Confirm" }).click();
  await expect(sipsBill).toContainText(`Handled by ${s}`);

  // Thandi's board is now a version behind Sipho's claim: refresh before her first write.
  await page.reload();
  for (const [amount, paidMinor] of [["1000", 100000], ["750", 175000], ["900", 265000]] as const) {
    await bill.getByRole("button", { name: "Record payment" }).click();
    await page.getByLabel("Amount · ZAR").fill(amount);
    await page.getByRole("button", { name: "Confirm" }).click();
    await expect(bill).toContainText(new RegExp(`${zar(paidMinor).source} paid`));
  }
  await expect(bill).toContainText(new RegExp(`${zar(265000).source} paid · Closed`));

  await page.getByRole("button", { name: "Budgets" }).click();
  await expect(budget).toContainText(new RegExp(`${zar(265000).source} used · ${zar(135000).source} available`));

  // An ordinary R1,500 purchase in the same category, split equally (the default), pushes the budget over.
  await page.goto(`/groups/${groupId}/expenses/new`);
  await page.getByLabel("What was it for?").fill("Extra appliances");
  await page.getByLabel("Amount", { exact: true }).fill("1500.00");
  await page.getByRole("button", { name: "Change" }).click();
  await page.getByLabel("Category").selectOption("utilities");
  await page.getByRole("button", { name: /^Save expense/ }).click();
  await page.waitForURL(new RegExp(`/groups/${groupId}$`));

  await openPlanBoard(page, groupId);
  await page.getByRole("button", { name: "Budgets" }).click();
  await expect(budget).toContainText(new RegExp(`${zar(415000).source} used · ${zar(15000).source} over`));

  // The overrun itself adds no debt: Sipho owes exactly his half of the ordinary purchase, nothing more.
  await expectHero(thandi.page, groupId, "You're owed", zar(75000), "from " + s);
  await expectHero(sipho.page, groupId, "You owe " + thandi.person.displayName, zar(75000));
  await close();
});

test("an invoice can be attached to a bill and downloaded, and stays private", async ({ browser }) => {
  const { thandi, sipho, groupId, close } = await groupWithTwo(browser, "Receipts");
  const page = thandi.page;
  page.on("dialog", (d) => void d.accept()); // Documents.tsx confirms the upload's audience before sending it.

  await openPlanBoard(page, groupId);
  await page.getByRole("button", { name: "Add bill" }).click();
  await page.getByLabel("Name").fill("Rent");
  await page.getByLabel("Amount · ZAR").fill("5000");
  await page.getByRole("button", { name: "Confirm" }).click();

  // The bill is saved before its invoices are asked for; the board reads itself again after a save.
  const bill = page.locator("article").filter({ hasText: "Rent" });
  await expect(page.getByRole("status").filter({ hasText: "Saved to the group." })).toBeVisible();
  await expect(bill).toContainText(new RegExp(`${zar(0).source} paid · ${zar(500000).source} left`));

  // A bill's files start closed behind Invoices; opened, its creator can attach one. They're read through the web's
  // session bridge (/web-api), never the ledger's public /api, which only takes the mobile app's bearer token.
  const [listed] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "GET" && folderPath.test(new URL(r.url()).pathname)),
    bill.getByRole("button", { name: "Invoices", exact: true }).click(),
  ]);
  expect(listed.status()).toBe(200);
  const [, listedGroup, billId] = folderPath.exec(new URL(listed.url()).pathname)!;
  expect(listedGroup).toBe(groupId);
  await expect(bill.getByRole("button", { name: "Refresh documents" })).toBeVisible();
  await expect(bill.getByText("No files to show.")).toBeVisible();
  await bill.getByLabel("Attach receipt").setInputFiles({ name: "invoice.png", mimeType: "image/png", buffer: PNG });

  // The real scanner passes it and the renderer redraws every upload as JPEG; left unshared, it's visible to no one else.
  await expect(bill.getByText(/^JPEG · Only you · expires \d{4}-\d{2}-\d{2}$/)).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    bill.getByRole("button", { name: "Download" }).click(),
  ]);
  expect(await download.failure()).toBeNull();
  const docId = /^kitty-([0-9a-f-]{36})\.jpeg$/.exec(download.suggestedFilename())?.[1];
  expect(docId, download.suggestedFilename()).toBeTruthy();
  const saved = await readFile((await download.path())!);
  // The cleaned copy, not the PNG that was sent: a whole JPEG, start and end markers included.
  expect([...saved.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
  expect([...saved.subarray(-2)]).toEqual([0xff, 0xd9]);

  const file = `/web-api/groups/${groupId}/documents/bill/${billId}/${docId}`;
  const own = await page.request.get(file, { headers: { "X-Kitty-Documents": "1" } });
  expect(own.status()).toBe(200);
  const body = (await own.json()) as { mediaType: string; content: string };
  expect(body.mediaType).toBe("image/jpeg");
  expect(Buffer.from(body.content, "base64").equals(saved)).toBe(true);

  // Sipho is in the group and can open the same bill's invoices, but Thandi's private one isn't there for him: no file,
  // nothing to download, and he can't attach to a bill he neither made nor handles.
  await openPlanBoard(sipho.page, groupId);
  const sipsBill = sipho.page.locator("article").filter({ hasText: "Rent" });
  await sipsBill.getByRole("button", { name: "Invoices", exact: true }).click();
  await expect(sipsBill.getByRole("button", { name: "Refresh documents" })).toBeVisible();
  await expect(sipsBill.getByText("No files to show.")).toBeVisible();
  await expect(sipsBill.getByText(/JPEG ·/)).toHaveCount(0);
  await expect(sipsBill.getByRole("button", { name: "Download" })).toHaveCount(0);
  await expect(sipsBill.getByLabel("Attach receipt")).toHaveCount(0);

  // Asking for it by id, signed in as himself, finds nothing either.
  const theirs = await sipho.page.request.get(file, { headers: { "X-Kitty-Documents": "1" } });
  expect(theirs.status()).toBe(404);
  await close();
});
