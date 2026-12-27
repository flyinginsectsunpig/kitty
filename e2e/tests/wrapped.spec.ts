import { expect, test } from "@playwright/test";
import { addEqualExpense, groupWithTwo } from "../support/group";
import { zar } from "../support/money";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("Kitty Wrapped tells the group's story one moment at a time, and draws a card to share", async ({ browser }) => {
  const { thandi, groupId, close } = await groupWithTwo(browser, "Durban");
  const t = thandi.person.displayName;
  const page = thandi.page;
  await addEqualExpense(page, groupId, "Petrol", "200.00");
  await addEqualExpense(page, groupId, "Braai", "300.00");

  await page.goto(`/groups/${groupId}`);
  await page.getByRole("link", { name: "Wrapped", exact: true }).click();
  await page.waitForURL(new RegExp(`/groups/${groupId}/wrapped$`));
  // The e2e stack runs without the AI service, so these are Kitty's own lines.
  const moment = page.getByTestId("wrapped-moment");
  await expect(moment).toHaveText(/Wrapped$/);
  await page.getByRole("button", { name: "Next" }).click();
  await expect(moment).toHaveText(new RegExp(`^2 expenses, ${zar(50000).source} in all\\.`));
  await expect(page.getByTestId("wrapped-figure")).toHaveText(new RegExp(`^${zar(50000).source}$`)); // the big fact
  await page.getByRole("button", { name: "Next" }).click();
  await expect(moment).toHaveText(new RegExp(`^The big one: Braai, ${zar(30000).source}, paid by ${escape(t)}\\.$`));

  const card = await page.request.post("/wrapped/card", { data: { title: "Durban", dates: "1 Dec 2026", facts: ["R 500 in all"] } });
  expect(card.status()).toBe(200);
  expect(card.headers()["content-type"]).toBe("image/png");
  expect((await card.body()).subarray(1, 4).toString()).toBe("PNG");
  await close();
});

test("the share card needs no session (the Android app asks for it without one)", async ({ playwright }, info) => {
  const anonymous = await playwright.request.newContext({ baseURL: info.project.use.baseURL });
  const card = await anonymous.post("/wrapped/card", { data: { title: "Durban", dates: "1 Dec 2026", facts: ["R 500 in all"] } });
  expect(card.status()).toBe(200);
  expect(card.headers()["content-type"]).toBe("image/png");
  const tooBig = await anonymous.post("/wrapped/card", { data: { title: "x".repeat(3000), dates: "d", facts: ["f"] } });
  expect(tooBig.status()).toBe(400);
  await anonymous.dispose();
});
