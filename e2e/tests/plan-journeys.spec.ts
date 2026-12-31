import { expect, test, type Page } from "@playwright/test";
import { expectHero, groupWithTwo } from "../support/group";
import { zar } from "../support/money";
import { act, choose, fact, latest, literal, openPlan, openPlans, startPlan, today } from "../support/plans";

// The plans as a member uses them today: started from a group's Plans tab with Kitty's cards, then each plan's own page.
// Every money step is reviewed before it's confirmed, and each journey ends on who owes whom from both phones.
// Each is a long journey across two phones (and the list waits on its 15 s sync), so each is marked slow: triple the time.

const money = (words: string, minor: number, after = "") => new RegExp(`${words}${zar(minor).source}${after}`);

test("a trip pot: started on the Table, money put in from both phones, and its holder spends from it without anyone owing", async ({ browser }) => {
  test.slow();
  const { thandi, sipho, groupId, close } = await groupWithTwo(browser, "Cape trip");
  const t = thandi.person.displayName;
  const s = sipho.person.displayName;
  const trip = "Cape Town trip";

  await startPlan(thandi.page, groupId, {
    card: "Pot", title: trip, category: "accommodation",
    fill: async (form) => form.getByLabel("Target (optional) · ZAR").fill("6000"),
    shown: [money("Target", 600000), "Accommodation"],
  });
  // Whoever starts a pot keeps its money.
  await expect(fact(thandi.page, trip, "Kept by")).toHaveText("You");

  await act(thandi.page, "Money in and out", {
    button: "Add money", amount: { label: "Amount · ZAR", value: "1500" },
    said: [money("Add ", 150000, ` to ${trip}`), "You hold this pot: this records money you've put in.", "No expense is recorded and nobody owes anything."],
    confirm: "Confirm and add", saved: money("Saved: you added ", 150000, ` to ${trip}`),
  });
  await expect(fact(thandi.page, trip, "In the pot")).toHaveText(zar(150000));

  // Sipho hands Thandi his part and records it from his own phone. Only the holder can spend from the pot.
  await openPlan(sipho.page, groupId, trip);
  await expect(fact(sipho.page, trip, "Kept by")).toHaveText(t);
  await act(sipho.page, "Money in and out", {
    button: "Add money", amount: { label: "Amount · ZAR", value: "1000" },
    said: [`${t} holds this pot: record it once you've given them the money.`, money("The pot will have ", 250000, ` of ${zar(600000).source}`)],
    confirm: "Confirm and add", saved: money("Saved: you added ", 100000),
  });
  await expect(sipho.page.getByRole("button", { name: "Spend from the pot" })).toHaveCount(0);

  // Thandi pays R900 for the booking out of what she holds: a purchase from the pot, not a new expense.
  await thandi.page.reload();
  await expect(fact(thandi.page, trip, "In the pot")).toHaveText(zar(250000));
  await act(thandi.page, "Money in and out", {
    button: "Spend from the pot",
    before: async (form) => expect(form).toContainText(money("You hold ", 250000, " for this pot.")),
    amount: { label: "Amount · ZAR", value: "900" },
    said: [
      money("You hold ", 250000, `: ${zar(160000).source} will be left in the pot.`),
      "Paid from the money you hold for the pot: no expense is recorded and nobody owes anything.",
      money("The goal stays ", 600000),
    ],
    confirm: "Confirm and spend", saved: money("Saved: you spent ", 90000, ` from ${trip}`),
  });

  // What's put in still counts towards the goal; only what's left is held.
  await expect(fact(thandi.page, trip, "In the pot")).toHaveText(zar(160000));
  const detail = thandi.page.getByRole("article", { name: trip });
  await expect(detail).toContainText(money("", 350000, "To go"));
  await expect(detail).toContainText(new RegExp(`${zar(250000).source} of ${zar(600000).source} · ${zar(160000).source} held`));
  await expect(latest(thandi.page)).toContainText(money("You spent ", 90000));
  await expect(latest(thandi.page)).toContainText(money(`${literal(s)} added `, 100000));
  await expect(latest(thandi.page)).toContainText(money("You added ", 150000));

  // Money in a pot and spent from it is nobody's debt.
  await expectHero(thandi.page, groupId, /Nothing to split yet|Everyone.s square/);
  await expectHero(sipho.page, groupId, /Nothing to split yet|Everyone.s square/);
  await close();
});

test("a household's monthly estimate: claimed, paid three ways, its total confirmed, and only the shared payment is owed", async ({ browser }) => {
  test.slow();
  const { thandi, sipho, groupId, close } = await groupWithTwo(browser, "Flat", "household");
  const t = thandi.person.displayName;
  const s = sipho.person.displayName;
  const bill = "Electricity";
  const due = today();

  await startPlan(thandi.page, groupId, {
    card: "Bill", title: bill, category: "utilities",
    fill: async (form) => {
      await choose(form, "Every month");
      await choose(form, "An estimate");
      await form.getByLabel("Estimated amount · ZAR").fill("1200");
      await form.getByLabel("First due on").fill(due);
    },
    shown: [money("Estimated amount", 120000), "An estimate: payments can go past it until its total is confirmed.", "Each month's bill is added before it's due"],
  });
  await expect(fact(thandi.page, bill, "Estimated amount")).toHaveText(zar(120000));
  await expect(fact(thandi.page, bill, "Repeats")).toHaveText("Every month");

  // Sipho says he'll handle it: nothing is paid by claiming.
  // The scheduler may already have added next month's bill under the same name.
  const occurrence = new URL(thandi.page.url()).searchParams.get("plan");
  expect(occurrence).toBeTruthy();
  const currentBill = (page: Page) => page.locator(`a[data-plan="${occurrence}"]`);
  await openPlans(sipho.page, groupId);
  await currentBill(sipho.page).filter({ hasText: bill }).click();
  await expect(sipho.page.getByRole("heading", { level: 2, name: bill })).toBeVisible();
  await act(sipho.page, "Handling and invoices", {
    button: "I'll handle it",
    said: [`You'll handle ${bill}`, "Claiming doesn't pay it. Nothing is paid or recorded, and nobody owes anything."],
    confirm: "Confirm: I'll handle it", saved: `Saved: you're handling ${bill}.`,
  });
  await expect(fact(sipho.page, bill, "Handled by")).toHaveText("You");

  // First payment, from household money: no expense, nobody owes.
  await act(sipho.page, "Pay towards it", {
    button: "Record a payment",
    before: async (form) => choose(form, "Household money"),
    amount: { label: "Amount · ZAR", value: "500" },
    said: [money("Paid so far will be ", 50000, ` of an estimated ${zar(120000).source}`), "Paid from household money: no expense is recorded and nobody owes anything."],
    confirm: "Confirm the payment", saved: money("Saved: you paid ", 50000, ` towards ${bill}`),
  });

  // Second, split by shares, one each (the household's default, shown before anything is confirmed): Thandi owes half.
  await act(sipho.page, "Pay towards it", {
    button: "Record a payment",
    before: async (form) => expect(form.getByRole("radio", { name: "Split by shares", exact: true })).toBeChecked(),
    amount: { label: "Amount · ZAR", value: "400" },
    said: [
      money("Your part · 1 share", 20000), money(`${literal(t)}'s part · 1 share`, 20000),
      money("Paid so far will be ", 90000), `${t} will owe you their part.`,
    ],
    confirm: "Confirm the payment", saved: money("Saved: you paid ", 40000),
  });

  // The real bill arrives: Sipho, who holds the claim, confirms its total. It can't be less than the R900 paid.
  await act(sipho.page, "Handling and invoices", {
    button: "Confirm the total",
    before: async (form) => expect(form).toContainText(money("Estimated at ", 120000, `, with ${zar(90000).source} paid so far`)),
    amount: { label: "Final total · ZAR", value: "1312.40" },
    said: [money("Final total", 131240), money("Left to pay", 41240), money("", 41240, " will be left to pay."), "It stops being an estimate"],
    confirm: "Confirm the total", saved: money(`Saved: ${bill}'s total is `, 131240),
  });
  await expect(fact(sipho.page, bill, "Amount")).toHaveText(zar(131240));
  await expect(fact(sipho.page, bill, "Left to pay")).toHaveText(zar(41240));

  // Third, the rest as his own: that pays it off, and there's nothing left to pay.
  await act(sipho.page, "Pay towards it", {
    button: "Record a payment",
    before: async (form) => {
      await expect(form).toContainText(money("", 41240, " left to pay."));
      await choose(form, "Just me");
    },
    amount: { label: "Amount · ZAR", value: "412.40" },
    said: ["That pays the bill in full.", "Recorded as an expense you paid, for you alone. Nobody owes anything."],
    confirm: "Confirm the payment", saved: money("Saved: you paid ", 41240),
  });
  await expect(fact(sipho.page, bill, "Paid so far")).toHaveText(zar(131240));
  await expect(fact(sipho.page, bill, "Left to pay")).toHaveText(zar(0));
  await expect(fact(sipho.page, bill, "Status")).toHaveText("Closed");
  await expect(sipho.page.getByRole("button", { name: "Record a payment" })).toHaveCount(0);

  // Paid off, it leaves the household's open plans; Thandi, the coordinator, opens it from its address and sees who
  // handled it and what was confirmed.
  const address = sipho.page.url();
  await openPlans(thandi.page, groupId);
  await expect(thandi.page.getByRole("button", { name: "Start a plan" })).toBeVisible();
  await expect(currentBill(thandi.page)).toHaveCount(0);
  await thandi.page.goto(address);
  await expect(fact(thandi.page, bill, "Handled by")).toHaveText(s);
  await expect(fact(thandi.page, bill, "Amount")).toHaveText(zar(131240));
  await expect(fact(thandi.page, bill, "Paid so far")).toHaveText(zar(131240));
  await expect(latest(thandi.page)).toContainText(`${s} said they'd handle it`);
  // Latest says the total was confirmed, not what it was: the amount is the plan's own figure, above.
  await expect(latest(thandi.page)).toContainText(`${s} confirmed the total`);
  for (const paid of [50000, 40000, 41240]) await expect(latest(thandi.page)).toContainText(money(`${literal(s)} paid `, paid));

  // Only the split payment moved money between them: R400 by one share each.
  await expectHero(sipho.page, groupId, "You're owed", zar(20000), `from ${t}`);
  await expectHero(thandi.page, groupId, `You owe ${s}`, zar(20000));
  await close();
});

test("a shared grocery list: adds and ticks reach the other phone, and the shop counts against the budget it's linked to", async ({ browser }) => {
  test.slow();
  const { thandi, sipho, groupId, close } = await groupWithTwo(browser, "Flat", "household");
  const t = thandi.person.displayName;
  const list = "Saturday shop";
  const budget = "Monthly groceries";

  await startPlan(thandi.page, groupId, {
    card: "Budget", title: budget, category: "groceries",
    fill: async (form) => form.getByLabel("Limit · ZAR").fill("2000"),
    shown: [money("Limit", 200000), "Every month, from this month"],
  });
  await startPlan(thandi.page, groupId, { card: "List", title: list, category: "groceries", shown: ["A shared list: no money changes hands."] });

  // Sipho has the list open on his phone before anything is on it.
  await openPlan(sipho.page, groupId, list);
  const siphosList = sipho.page.getByRole("region", { name: "On the list" });
  await expect(siphosList).toContainText("Nothing on the list yet.");

  // Thandi adds three things from hers.
  const add = thandi.page.getByRole("form", { name: "Add to the list" });
  for (const [text, quantity, price] of [["Milk", "2", "32"], ["Bread", "", ""], ["Eggs", "", ""]] as const) {
    await add.getByLabel("Item", { exact: true }).fill(text);
    if (quantity) await add.getByLabel("How many (optional)").fill(quantity);
    if (price) await add.getByLabel("Rough price · ZAR (optional)").fill(price);
    await add.getByRole("button", { name: "Add", exact: true }).click();
    await expect(add).toContainText(`Added ${text}.`);
  }

  // They show up on Sipho's phone without him reloading: an open list reads itself again every 15 s.
  const sync = { timeout: 25_000 };
  for (const text of ["Milk", "Bread", "Eggs"]) await expect(sipho.page.getByRole("checkbox", { name: text })).toBeVisible(sync);
  await expect(siphosList).toContainText(money("× 2 · about ", 3200));

  // At the shop Sipho ticks what he buys, by keyboard; each tick saves before the next.
  const shop = sipho.page.getByRole("region", { name: "Finish the shop" });
  for (const [text, ticked] of [["Milk", "1 item ticked."], ["Bread", "2 items ticked."]] as const) {
    const box = sipho.page.getByRole("checkbox", { name: text });
    await box.focus();
    await box.press("Space");
    await expect(box).toBeChecked();
    await expect(shop).toContainText(ticked);
  }
  // And Thandi sees his ticks on hers, again without reloading.
  await expect(thandi.page.getByRole("checkbox", { name: "Milk" })).toBeChecked(sync);
  await expect(thandi.page.getByRole("checkbox", { name: "Bread" })).toBeChecked(sync);
  await expect(thandi.page.getByRole("checkbox", { name: "Eggs" })).not.toBeChecked();

  // Done shopping: R187,50 split by one share each, counted against the budget he picks.
  await shop.getByRole("button", { name: "Done shopping" }).click();
  await shop.getByLabel("Total paid · ZAR").fill("187.50");
  await expect(shop.getByRole("radio", { name: "Split by shares", exact: true })).toBeChecked();
  await choose(shop, new RegExp(`^${budget}`));
  await shop.getByRole("button", { name: "Review" }).click();
  const review = shop.getByRole("group", { name: "Check and confirm" });
  for (const line of [
    money("Record ", 18750, ` for ${list}`), money("Your part · 1 share", 9375), money(`${literal(t)}'s part · 1 share`, 9375),
    `Budget${budget}`, "Milk × 2", "Bread", `Counts against ${budget} only, as Groceries spending.`, `You paid: ${t} will owe you their part.`,
    "1 item not ticked stays on the list.",
  ]) await expect(review).toContainText(line);
  await review.getByRole("button", { name: "Confirm and record" }).click();
  await expect(shop).toContainText(money("Shop recorded: ", 18750, ` for ${list}, counted against ${budget}. Anything not ticked stays on the list.`));

  // Only what was ticked left the list.
  await expect(sipho.page.getByRole("checkbox", { name: "Eggs" })).not.toBeChecked();
  await expect(sipho.page.getByRole("checkbox", { name: "Milk" })).toHaveCount(0);
  await expect(sipho.page.getByRole("checkbox", { name: "Bread" })).toHaveCount(0);
  await thandi.page.reload();
  await expect(thandi.page.getByRole("checkbox", { name: "Eggs" })).toBeVisible();
  await expect(thandi.page.getByRole("checkbox", { name: "Milk" })).toHaveCount(0);

  // The budget it was linked to counts it.
  await openPlan(thandi.page, groupId, budget);
  await expect(fact(thandi.page, budget, "Spent")).toHaveText(zar(18750));
  await expect(thandi.page.getByRole("article", { name: budget })).toContainText(money("", 181250, `Left of ${zar(200000).source}`));

  // And Thandi owes Sipho her share of the shop.
  await expectHero(sipho.page, groupId, "You're owed", zar(9375), `from ${t}`);
  await expectHero(thandi.page, groupId, `You owe ${sipho.person.displayName}`, zar(9375));
  await close();
});
