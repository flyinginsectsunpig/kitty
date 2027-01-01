import type { PlainDraft } from "@kitty/core";
import { fireEvent, screen, waitFor } from "expo-router/testing-library";
import { Text } from "react-native";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import NewExpense from "../src/app/(app)/groups/[id]/expenses/new";
import Planning from "../src/app/(app)/groups/[id]/planning";
import GroupsIndex from "../src/app/(app)/(tabs)/home";
import type { AiClient } from "../src/ai";
import { fakeLedger, json, type Call, type Handler } from "./support/fake-ledger";
import { budget, G, group, groupRoutes, ME, planDetail, planList, SAM } from "./support/group";
import { renderApp } from "./support/render-app";
import { noDrafts } from "./support/no-drafts";

const routes = {
  "(app)/(tabs)/home": GroupsIndex,
  "(app)/groups/[id]/_layout": GroupLayout,
  "(app)/groups/[id]/index": () => <Text>Group home</Text>,
  "(app)/groups/[id]/expenses/new": NewExpense,
};

const groupsList = { "GET /groups": () => json(200, [{ id: G, name: "Flat 4B", baseCurrency: "ZAR", memberCount: 2, myNet: [] }]) };

const base = {
  groupId: G,
  members: [
    { id: ME, displayName: "Zee" },
    { id: SAM, displayName: "Sam" },
  ],
  groups: [{ id: G, name: "Flat 4B" }],
  parsed: {},
};

const dinner: PlainDraft = {
  ...base,
  intent: "expense",
  issues: [],
  expense: {
    description: "Dinner",
    category: "food",
    currency: "ZAR",
    amountMinor: 30000,
    occurredOn: "2026-11-25",
    payerMemberId: ME,
    split: "equal",
    participants: [
      { memberId: ME, name: "me", amountMinor: null },
      { memberId: SAM, name: "Sam", amountMinor: null },
    ],
  },
};

const fakeAi = (result: Awaited<ReturnType<AiClient["parse"]>>): AiClient & { texts: string[] } => {
  const texts: string[] = [];
  return {
    texts,
    ...noDrafts,
    parse: async (text) => (texts.push(text), result),
    resolve: async () => result,
    ask: async () => ({ error: "unexpected" }),
  };
};

async function type(sentence: string) {
  await fireEvent.changeText(await screen.findByLabelText("Add an expense or a reminder in a sentence"), sentence);
  await fireEvent.press(screen.getByText("Go"));
}

test("a sentence shows the card and Save posts the expense", async () => {
  const { client, calls } = fakeLedger(groupRoutes({ ...groupsList, [`POST /groups/${G}/expenses`]: () => json(201, {}) }));
  const ai = fakeAi({ draft: dinner });
  const { app } = await renderApp(routes, client, "/home", ai);

  await type("dinner R300 with Sam");
  expect(await screen.findByText(/Dinner · R\s300,00/)).toBeTruthy();
  expect(ai.texts).toEqual(["dinner R300 with Sam"]);
  await fireEvent.press(screen.getByText("Save"));

  await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === `/groups/${G}/expenses`)).toBe(true));
  const post = calls.find((c) => c.path === `/groups/${G}/expenses`)!;
  expect(post.body).toMatchObject({ description: "Dinner", amountMinor: 30000, payers: [{ memberId: ME, amountMinor: 30000 }] });
  expect(post.body.split.participants.map((p: { memberId: string }) => p.memberId)).toEqual([ME, SAM]);
  await waitFor(() => expect(app.getPathname()).toBe(`/groups/${G}`));
});

test("a planned bill from a sentence: nothing saved on the card; the group's focused editor shows every field, then one confirmed command", async () => {
  const water: PlainDraft = {
    ...base,
    intent: "planning",
    issues: [],
    planningMemberId: ME,
    planning: { kind: "bill", title: "Water", amountMinor: 45000, currency: "ZAR", dueOn: "2026-12-28", itemId: null },
  };
  const board = { version: 4, month: "2026-12", currency: "ZAR", household: false, coordinatorId: null, meId: ME, reminders: false, items: [], activity: [],
    removedIds: [], missingRates: 0 };
  const { client, calls } = fakeLedger(groupRoutes({
    ...groupsList,
    "GET /me/plans": () => json(200, []),
    [`GET /groups/${G}/planning`]: () => json(200, board),
    [`POST /groups/${G}/planning`]: () => json(200, { ...board, version: 5 }),
  }));
  const { app } = await renderApp({ ...routes, "(app)/groups/[id]/planning": Planning }, client, "/home", fakeAi({ draft: water }));

  await type("water bill R450 due 28 December");
  expect(await screen.findByText(/Bill · Water · R\s450,00 · due 2026-12-28/)).toBeTruthy();
  await fireEvent.press(screen.getByText("Review in Plans"));
  expect(await screen.findByRole("header", { name: "Add bill · Water" })).toBeTruthy();
  expect(app.getPathname()).toBe(`/groups/${G}/planning`);
  expect(calls.filter((c) => c.method === "POST")).toEqual([]); // nothing saved until it's checked here

  await fireEvent.press(screen.getByRole("button", { name: "Review before saving" }));
  await fireEvent.press(screen.getByRole("button", { name: "Confirm: Add bill · Water" }));
  expect(await screen.findByText("Saved to the group.")).toBeTruthy();
  const posts = calls.filter((c) => c.method === "POST");
  expect(posts.map((c) => c.path)).toEqual([`/groups/${G}/planning`]);
  expect(posts[0]!.body).toMatchObject({ action: "bill", title: "Water", amountMinor: 45000, dueOn: "2026-12-28", version: 4 });
});

describe("a newer planning card: checked against the group, then one confirmed request", () => {
  const POT = "aaaaaaaa-0000-4000-8000-000000000001";
  const LIST = "aaaaaaaa-0000-4000-8000-000000000002";
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const planningCard = (plan: object, legacy: PlainDraft["planning"] = null): PlainDraft => ({ ...base, intent: "planning", issues: [], planningMemberId: ME, planning: legacy, plan });
  const billPlan = { kind: "bill", action: "create", planId: null, title: "Water", currency: "ZAR", amountMinor: 35000, dueOn: "2026-12-25", custody: null, item: null };
  const listPlan = { kind: "list", action: "add_item", planId: LIST, title: "Woolies", currency: null, amountMinor: null, dueOn: null, custody: null, item: { text: "bread", quantity: 2 } };
  const potPlan = { kind: "pot", action: "contribute", planId: POT, title: "Holiday", currency: "ZAR", amountMinor: 50000, dueOn: null, custody: "members", item: null };
  const board = planList("2026-12", []);
  const woolies = { ...budget(LIST, "Woolies", "2026-12-01"), kind: "list" as const, targetMinor: null, remainingMinor: null, budgetPeriod: null, itemCount: 3, itemsLeft: 1 };
  const holiday = { ...budget(POT, "Holiday", "2026-12-01"), kind: "pot" as const, custody: "members" as const, budgetPeriod: null };
  const planRoutes = (extra: Record<string, Handler> = {}) => groupRoutes({
    ...groupsList,
    "GET /me/plans": () => json(200, []),
    [`GET /groups/${G}/plans`]: () => json(200, { ...board, version: 4 }),
    [`GET /groups/${G}/plans/${LIST}`]: () => json(200, { ...planDetail(woolies), version: 9 }),
    [`GET /groups/${G}/plans/${POT}`]: () => json(200, { ...planDetail(holiday), version: 7 }),
    ...extra,
  });
  const posts = (calls: Call[]) => calls.filter((c) => c.method === "POST");

  test("a bill: nothing is read or saved until Check; Confirm sends one request at the version read, then the plan opens", async () => {
    // The ledger makes the bill under the request's operation ID, exactly as sent.
    const made = async (req: Request) => {
      const { id } = (await req.json()) as { id: string };
      return json(201, planDetail({ ...budget(id, "Water", "2026-12-25"), kind: "bill", targetMinor: 35000, remainingMinor: 35000, budgetPeriod: null }));
    };
    const { client, calls } = fakeLedger(planRoutes({ [`POST /groups/${G}/plans`]: made }));
    const { app } = await renderApp({ ...routes, "(app)/(tabs)/plans": () => <Text>Plans</Text> }, client, "/home", fakeAi({ draft: planningCard(billPlan) }));

    await type("Add bill Water R350 due Friday");
    expect(await screen.findByText(/^Add bill · Water · R\s350,00 · due 2026-12-25$/)).toBeTruthy();
    expect(screen.getByText("Plan a cost without adding debt. Choose who pays when it happens.")).toBeTruthy();
    expect(screen.queryByText("Review in Plans")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Confirm/ })).toBeNull();
    expect(calls.filter((c) => c.path.startsWith(`/groups/${G}/plans`))).toEqual([]);

    await fireEvent.press(screen.getByText("Check and confirm"));
    const confirm = await screen.findByRole("button", { name: /^Confirm: Add bill · Water/ });
    expect(posts(calls)).toEqual([]);
    await fireEvent.press(confirm);

    expect(await screen.findByText(/^Saved: the bill Water for R\s350,00\.$/)).toBeTruthy();
    const [post] = posts(calls);
    expect(posts(calls)).toHaveLength(1);
    expect(post!.path).toBe(`/groups/${G}/plans`);
    expect(post!.body).toEqual({ id: expect.stringMatching(UUID), version: 4, kind: "bill", title: "Water", targetMinor: 35000, dueOn: "2026-12-25", monthly: false, estimated: false });
    expect(post!.headers.get("Idempotency-Key")).toBe(post!.body.id);

    await fireEvent.press(screen.getByText("Open Water"));
    await waitFor(() => expect(app.getPathname()).toBe("/plans"));
  });

  test("a list item: a second tap on Confirm while the first is out sends nothing more", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const { client, calls } = fakeLedger(planRoutes({ [`POST /groups/${G}/plans/${LIST}/items`]: async () => (await held, json(200, planDetail(woolies))) }));
    await renderApp(routes, client, "/home", fakeAi({ draft: planningCard(listPlan) }));

    await type("Put 2 loaves of bread on our Woolies list");
    expect(await screen.findByText("Add to list · Woolies · bread ×2")).toBeTruthy();
    await fireEvent.press(screen.getByText("Check and confirm"));
    const confirm = await screen.findByRole("button", { name: "Confirm: Add to list · Woolies · bread ×2" });
    await fireEvent.press(confirm);
    await fireEvent.press(confirm);
    release();

    expect(await screen.findByText("Saved: bread ×2 is on Woolies.")).toBeTruthy();
    expect(posts(calls)).toHaveLength(1);
    expect(posts(calls)[0]!.body).toEqual({ id: expect.stringMatching(UUID), version: 9, text: "bread", quantity: 2 });
  });

  test("no answer: Try again sends the very same request, never a second one with a new ID", async () => {
    let tries = 0;
    const { client, calls } = fakeLedger(planRoutes({
      [`POST /groups/${G}/plans/${POT}/contributions`]: () => {
        if (++tries === 1) throw new TypeError("Network request failed");
        return json(200, planDetail(holiday));
      },
    }));
    await renderApp(routes, client, "/home", fakeAi({ draft: planningCard(potPlan) }));

    await type("I contributed R500 towards Holiday");
    await fireEvent.press(await screen.findByText("Check and confirm"));
    await fireEvent.press(await screen.findByRole("button", { name: /^Confirm: Add to pot · Holiday/ }));
    expect(await screen.findByText("Kitty didn't say whether that saved. Try again: it won't be saved twice.")).toBeTruthy();
    expect(screen.queryByText("Check again")).toBeNull();

    await fireEvent.press(screen.getByText("Try again"));
    expect(await screen.findByText(/^Saved: you added R\s500,00 to Holiday\.$/)).toBeTruthy();
    const [first, second] = posts(calls);
    expect(second!.body).toEqual(first!.body);
    expect(second!.headers.get("Idempotency-Key")).toBe(first!.headers.get("Idempotency-Key"));
    expect(first!.body).toEqual({ id: expect.stringMatching(UUID), version: 7, amountMinor: 50000 });
  });

  test("the plans changed since the check: nothing written over; Check again reads afresh with a new operation ID", async () => {
    let version = 7;
    const { client, calls } = fakeLedger(planRoutes({
      [`GET /groups/${G}/plans/${POT}`]: () => json(200, { ...planDetail(holiday), version }),
      [`POST /groups/${G}/plans/${POT}/contributions`]: () => (version === 7 ? ((version = 8), json(409, { code: "plan_changed" })) : json(200, planDetail(holiday))),
    }));
    await renderApp(routes, client, "/home", fakeAi({ draft: planningCard(potPlan) }));

    await type("I contributed R500 towards Holiday");
    await fireEvent.press(await screen.findByText("Check and confirm"));
    await fireEvent.press(await screen.findByRole("button", { name: /^Confirm: Add to pot/ }));
    expect(await screen.findByText("The group's plans changed. Check again before confirming.")).toBeTruthy();

    await fireEvent.press(screen.getByText("Check again"));
    await fireEvent.press(await screen.findByRole("button", { name: /^Confirm: Add to pot/ }));
    expect(await screen.findByText(/^Saved: you added/)).toBeTruthy();
    const [stale, fresh] = posts(calls);
    expect(stale!.body.version).toBe(7);
    expect(fresh!.body.version).toBe(8);
    expect(fresh!.body.id).not.toBe(stale!.body.id);
  });

  test("a member removed from the group: refused at the check, nothing sent, nothing more to tap", async () => {
    const { client, calls } = fakeLedger(planRoutes({ [`GET /groups/${G}`]: () => json(200, { ...group, members: group.members.slice(1) }) }));
    await renderApp(routes, client, "/home", fakeAi({ draft: planningCard(potPlan) }));

    await type("I contributed R500 towards Holiday");
    await fireEvent.press(await screen.findByText("Check and confirm"));
    expect(await screen.findByText("This group or plan isn't available to you any more.")).toBeTruthy();
    expect(screen.queryByText("Check again")).toBeNull();
    expect(posts(calls)).toEqual([]);
  });

  test("a member removed after the check: Confirm checks again, sends nothing and never says saved", async () => {
    let removed = false;
    const { client, calls } = fakeLedger(planRoutes({
      [`GET /groups/${G}`]: () => json(200, removed ? { ...group, members: group.members.slice(1) } : group),
      [`POST /groups/${G}/plans/${POT}/contributions`]: () => json(200, planDetail(holiday)),
    }));
    await renderApp(routes, client, "/home", fakeAi({ draft: planningCard(potPlan) }));

    await type("I contributed R500 towards Holiday");
    await fireEvent.press(await screen.findByText("Check and confirm"));
    const confirm = await screen.findByRole("button", { name: /^Confirm: Add to pot · Holiday/ });
    removed = true;
    await fireEvent.press(confirm);

    expect(await screen.findByText("This group or plan isn't available to you any more.")).toBeTruthy();
    expect(screen.queryByText(/^Saved:/)).toBeNull();
    expect(screen.queryByText("Try again")).toBeNull();
    expect(posts(calls)).toEqual([]);
  });

  test("a pot closed since the draft is refused", async () => {
    const { client, calls } = fakeLedger(planRoutes({ [`GET /groups/${G}/plans/${POT}`]: () => json(200, planDetail({ ...holiday, closed: true })) }));
    await renderApp(routes, client, "/home", fakeAi({ draft: planningCard(potPlan) }));

    await type("I contributed R500 towards Holiday");
    await fireEvent.press(await screen.findByText("Check and confirm"));
    expect(await screen.findByText("That plan is closed or has changed since this draft was made. Ask again.")).toBeTruthy();
    expect(posts(calls)).toEqual([]);
  });

  test("a malformed card is refused, never shown as an older card", async () => {
    const { client } = fakeLedger(planRoutes());
    const legacy = { kind: "bill" as const, title: "Water", amountMinor: 35000, currency: "ZAR", dueOn: null, itemId: null };
    await renderApp(routes, client, "/home", fakeAi({ draft: planningCard({ ...billPlan, amountMinor: 35000.5 }, legacy) }));

    await type("Add bill Water R350");
    expect(await screen.findByText("This plan draft can't be used. Ask again, or add it in Plans.")).toBeTruthy();
    expect(screen.queryByText("Review in Plans")).toBeNull();
    expect(screen.queryByText("Check and confirm")).toBeNull();
  });
});

test("the card shows each person's share", async () => {
  const { client } = fakeLedger(groupRoutes(groupsList));
  await renderApp(routes, client, "/home", fakeAi({ draft: dinner }));

  await type("dinner R300 with Sam");

  expect(await screen.findByText(/^Zee R\s150,00 · Sam R\s150,00$/)).toBeTruthy();
});

test("a retried Save keeps its key and its expense id", async () => {
  let attempts = 0;
  const { client, calls } = fakeLedger(
    groupRoutes({
      ...groupsList,
      [`POST /groups/${G}/expenses`]: () => {
        attempts++;
        if (attempts === 1) throw new TypeError("Network request failed");
        return json(201, {});
      },
    }),
  );
  await renderApp(routes, client, "/home", fakeAi({ draft: dinner }));

  await type("dinner R300 with Sam");
  await fireEvent.press(await screen.findByText("Save"));
  expect(await screen.findByText("Couldn't reach Kitty. Check your connection and try again.")).toBeTruthy();
  await fireEvent.press(screen.getByText("Save"));

  await waitFor(() => expect(attempts).toBe(2));
  const posts = calls.filter((c) => c.path === `/groups/${G}/expenses`);
  expect(posts[1]!.headers.get("Idempotency-Key")).toBe(posts[0]!.headers.get("Idempotency-Key"));
  expect(posts[1]!.body.id).toBe(posts[0]!.body.id);
});

test("Edit with a currency Kitty doesn't know opens an empty form instead of crashing", async () => {
  const { client } = fakeLedger(groupRoutes(groupsList));
  const odd: PlainDraft = { ...dinner, expense: { ...dinner.expense!, currency: "XYZ" } };
  const { app } = await renderApp(routes, client, "/home", fakeAi({ draft: odd }));

  await type("dinner 300 xyz");
  await fireEvent.press(await screen.findByText("Edit"));

  await waitFor(() => expect(app.getPathname()).toBe(`/groups/${G}/expenses/new`));
  expect((await screen.findByLabelText("What was it for?")).props.value).toBe("");
});

test("an ambiguous name blocks Save until picked", async () => {
  const { client } = fakeLedger(groupRoutes(groupsList));
  const unsure: PlainDraft = {
    ...dinner,
    expense: { ...dinner.expense!, participants: [dinner.expense!.participants[0]!, { memberId: null, name: "S", amountMinor: null }] },
    issues: [{ field: "people[1]", kind: "ambiguous", text: "S", candidates: [SAM, ME] }],
  };
  await renderApp(routes, client, "/home", fakeAi({ draft: unsure }));

  await type("dinner R300 with S");
  expect(await screen.findByText("Which S?")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Save" }).props.accessibilityState).toMatchObject({ disabled: true });
  await fireEvent.press(screen.getByRole("button", { name: "Sam" }));

  expect(screen.getByRole("button", { name: "Save" }).props.accessibilityState).toMatchObject({ disabled: false });
});

test("Edit opens the form pre-filled", async () => {
  const { client } = fakeLedger(groupRoutes(groupsList));
  const { app } = await renderApp(routes, client, "/home", fakeAi({ draft: dinner }));

  await type("dinner R300 with Sam");
  await fireEvent.press(await screen.findByText("Edit"));

  await waitFor(() => expect(app.getPathname()).toBe(`/groups/${G}/expenses/new`));
  expect((await screen.findByLabelText("What was it for?")).props.value).toBe("Dinner");
  expect(screen.getByLabelText("Amount").props.value).toBe("300,00");
});

test("a reminder card shows the balance and Send posts the reminder", async () => {
  const { client, calls } = fakeLedger(groupRoutes({ ...groupsList, [`POST /groups/${G}/reminders`]: () => json(204) }));
  const remind: PlainDraft = {
    ...base,
    intent: "reminder",
    issues: [],
    reminder: { memberId: SAM, name: "Sam", owedMinorByCurrency: { ZAR: 15000 }, statedAmountMinor: 2000, statedCurrency: "ZAR" },
  };
  await renderApp(routes, client, "/home", fakeAi({ draft: remind }));

  await type("tell Sam he owes me R20");
  expect(await screen.findByText(/Remind Sam that they owe you R\s150,00 in Flat 4B\?/)).toBeTruthy();
  expect(screen.getByText(/You said R\s20,00; Kitty's balance says R\s150,00\./)).toBeTruthy();
  await fireEvent.press(screen.getByText("Send reminder"));

  await waitFor(() => expect(calls.find((c) => c.path === `/groups/${G}/reminders`)?.body).toEqual({ memberId: SAM }));
  expect(await screen.findByText("Reminder sent to Sam.")).toBeTruthy();
});

test("already reminded today says so", async () => {
  const { client } = fakeLedger(
    groupRoutes({ ...groupsList, [`POST /groups/${G}/reminders`]: () => json(429, { code: "already_reminded" }) }),
  );
  const remind: PlainDraft = {
    ...base,
    intent: "reminder",
    issues: [],
    reminder: { memberId: SAM, name: "Sam", owedMinorByCurrency: { ZAR: 15000 }, statedAmountMinor: null, statedCurrency: "ZAR" },
  };
  await renderApp(routes, client, "/home", fakeAi({ draft: remind }));

  await type("remind Sam");
  await fireEvent.press(await screen.findByText("Send reminder"));

  expect(await screen.findByText("You've already reminded them today.")).toBeTruthy();
});

test("ai unavailable offers the full form", async () => {
  const { client } = fakeLedger(groupRoutes(groupsList));
  await renderApp(routes, client, "/home", fakeAi({ error: "ai_unavailable" }));

  await type("dinner R300 with Sam");

  expect(await screen.findByText("Kitty can't read sentences right now. Use the form instead.")).toBeTruthy();
});

describe("a payment card", () => {
  const PIZZA = "44444444-4444-4444-8444-444444444444";
  const UBER = "55555555-5555-4555-8555-555555555555";
  const pizza = { expenseId: PIZZA, description: "Pizza", date: "2026-11-01", openMinor: 9500 };
  const uber = { expenseId: UBER, description: "Uber", date: "2026-11-10", openMinor: 2500 };
  const uberPayment = (covers: { expenseId: string; amountMinor: number }[]): PlainDraft => ({
    ...base,
    parsed: { kind: "payment", counterpart: "Sam", direction: "i_paid" },
    intent: "payment",
    issues: [],
    payment: {
      fromMemberId: ME,
      toMemberId: SAM,
      currency: "ZAR",
      amountMinor: covers.reduce((sum, c) => sum + c.amountMinor, 0),
      statedAmountMinor: null,
      openItems: [pizza, uber],
      covers,
    },
  });
  const money = (minor: number) => ({ currency: "ZAR", minor, text: "" });
  const openBoth = (iOwe: number, theyOwe: number) => ({
    fromMemberId: ME,
    toMemberId: SAM,
    currencies: [{ currency: "ZAR", fromOwes: [], fromOwesTotal: money(iOwe), toOwes: [], toOwesTotal: money(theyOwe) }],
  });

  test("a payment card saves the covers", async () => {
    const { client, calls } = fakeLedger(groupRoutes({ ...groupsList, [`POST /groups/${G}/settlements`]: () => json(201, {}) }));
    await renderApp(routes, client, "/home", fakeAi({ draft: uberPayment([{ expenseId: UBER, amountMinor: 2500 }]) }));

    await type("paid Sam for the Uber");
    expect(await screen.findByText(/^You paid Sam R\s25,00$/)).toBeTruthy();
    await fireEvent.press(screen.getByText("Save"));

    expect(await screen.findByText("Payment recorded.")).toBeTruthy();
    const post = calls.find((c) => c.method === "POST" && c.path === `/groups/${G}/settlements`)!;
    expect(post.body).toMatchObject({ fromMemberId: ME, toMemberId: SAM, currency: "ZAR", amountMinor: 2500, covers: [{ expenseId: UBER, amountMinor: 2500 }], manual: true });
    expect(post.body).not.toHaveProperty("suggestionVersion");
    expect(post.headers.get("Idempotency-Key")).toBe(post.body.id);
  });

  test("the card says what each ticked item gets before saving", async () => {
    const { client } = fakeLedger(groupRoutes(groupsList));
    const part: PlainDraft = {
      ...uberPayment([{ expenseId: PIZZA, amountMinor: 5000 }]),
    };
    part.payment = { ...part.payment!, statedAmountMinor: 5000 };
    await renderApp(routes, client, "/home", fakeAi({ draft: part }));

    await type("paid Sam R50 for the pizza");
    expect(await screen.findByText(/^Pizza: R\s50,00 of R\s95,00$/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("checkbox", { name: /^Uber/ }));

    expect(await screen.findByText("Uber: not covered, the payment runs out")).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: /^Uber/ }).props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.getByText(/^You paid Sam R\s50,00$/)).toBeTruthy();
  });

  test("saving a payment reloads the groups list", async () => {
    const { client, calls } = fakeLedger(groupRoutes({ ...groupsList, [`POST /groups/${G}/settlements`]: () => json(201, {}) }));
    await renderApp(routes, client, "/home", fakeAi({ draft: uberPayment([{ expenseId: UBER, amountMinor: 2500 }]) }));

    await type("paid Sam for the Uber");
    await fireEvent.press(await screen.findByText("Save"));

    expect(await screen.findByText("Payment recorded.")).toBeTruthy();
    await waitFor(() => expect(calls.filter((c) => c.method === "GET" && c.path === "/groups")).toHaveLength(2));
  });

  test("unticking an item re-totals the card", async () => {
    const { client } = fakeLedger(groupRoutes(groupsList));
    const both = uberPayment([
      { expenseId: PIZZA, amountMinor: 9500 },
      { expenseId: UBER, amountMinor: 2500 },
    ]);
    await renderApp(routes, client, "/home", fakeAi({ draft: both }));

    await type("paid Sam for the pizza and the Uber");
    expect(await screen.findByText(/^You paid Sam R\s120,00$/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("checkbox", { name: /^Pizza · 1 Nov · R\s95,00 open$/ }));

    expect(await screen.findByText(/^You paid Sam R\s25,00$/)).toBeTruthy();
  });

  test("the counting-both line shows after saving", async () => {
    const { client } = fakeLedger(
      groupRoutes({
        ...groupsList,
        [`POST /groups/${G}/settlements`]: () => json(201, {}),
        [`GET /groups/${G}/open-items`]: () => json(200, openBoth(3000, 5000)),
      }),
    );
    await renderApp(routes, client, "/home", fakeAi({ draft: uberPayment([{ expenseId: UBER, amountMinor: 2500 }]) }));

    await type("paid Sam for the Uber");
    await fireEvent.press(await screen.findByText("Save"));

    expect(await screen.findByText("Payment recorded.")).toBeTruthy();
    expect(await screen.findByText(/^Counting what Sam owes you, Sam owes you R\s20,00\.$/)).toBeTruthy();
  });

  test("a retried Save keeps its key; a changed card gets a new one", async () => {
    let attempts = 0;
    const { client, calls } = fakeLedger(
      groupRoutes({
        ...groupsList,
        [`POST /groups/${G}/settlements`]: () => {
          attempts++;
          if (attempts <= 2) throw new TypeError("Network request failed");
          return json(201, {});
        },
      }),
    );
    const both = uberPayment([
      { expenseId: PIZZA, amountMinor: 9500 },
      { expenseId: UBER, amountMinor: 2500 },
    ]);
    await renderApp(routes, client, "/home", fakeAi({ draft: both }));

    await type("paid Sam for the pizza and the Uber");
    await fireEvent.press(await screen.findByText("Save"));
    expect(await screen.findByText("Couldn't reach Kitty. Check your connection and try again.")).toBeTruthy();
    await fireEvent.press(screen.getByText("Save"));
    await waitFor(() => expect(attempts).toBe(2));
    await fireEvent.press(screen.getByRole("checkbox", { name: /^Pizza/ }));
    await fireEvent.press(screen.getByText("Save"));

    expect(await screen.findByText("Payment recorded.")).toBeTruthy();
    const keys = calls.filter((c) => c.path === `/groups/${G}/settlements`).map((c) => c.headers.get("Idempotency-Key"));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  test("an item that matched several open items is picked on the card", async () => {
    const { client } = fakeLedger(groupRoutes(groupsList));
    const unsure: PlainDraft = {
      ...uberPayment([]),
      issues: [{ field: "payment.items[0]", kind: "ambiguous", text: "food", candidates: [PIZZA, UBER] }],
    };
    await renderApp(routes, client, "/home", fakeAi({ draft: unsure }));

    await type("paid Sam for the food");
    expect(await screen.findByText("Which food?")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" }).props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.press(screen.getByRole("button", { name: /^Pizza · 1 Nov/ }));

    expect(await screen.findByText(/^You paid Sam R\s95,00$/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" }).props.accessibilityState).toMatchObject({ disabled: false });
  });

  test("picking the other person reads the sentence again with that name", async () => {
    const { client } = fakeLedger(groupRoutes(groupsList));
    const unsure: PlainDraft = {
      ...uberPayment([]),
      payment: { ...uberPayment([]).payment!, toMemberId: null, openItems: [] },
      issues: [{ field: "payment.counterpart", kind: "no_match", text: "Sammy", candidates: [] }],
    };
    const resolved: unknown[] = [];
    const ai: AiClient = {
      ...noDrafts,
    parse: async () => ({ draft: unsure }),
      resolve: async (parsed, groupId) => (resolved.push({ parsed, groupId }), { draft: uberPayment([{ expenseId: UBER, amountMinor: 2500 }]) }),
      ask: async () => ({ error: "unexpected" }),
    };
    await renderApp(routes, client, "/home", ai);

    await type("paid Sammy for the Uber");
    expect(await screen.findByText("“Sammy” isn't someone you can pay in this group. Who did you mean?")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Zee" })).toBeNull(); // not yourself
    await fireEvent.press(screen.getByRole("button", { name: "Sam" }));

    expect(await screen.findByText(/^You paid Sam R\s25,00$/)).toBeTruthy();
    expect(resolved).toEqual([{ parsed: { kind: "payment", counterpart: "Sam", direction: "i_paid" }, groupId: G }]);
  });
});
