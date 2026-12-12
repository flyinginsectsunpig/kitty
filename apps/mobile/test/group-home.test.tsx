import type { PlainDraft } from "@kitty/core";
import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import Activity from "../src/app/(app)/groups/[id]/activity";
import Overview from "../src/app/(app)/groups/[id]/index";
import type { AiClient } from "../src/ai";
import { describeSchedule } from "@kitty/core";
import { localToday } from "../src/lib/day-month";
import { fakeLedger, json } from "./support/fake-ledger";
import { G, groupRoutes, ME, SAM } from "./support/group";
import { renderApp } from "./support/render-app";
import { openTellKitty } from "./support/tell-kitty";
import { noDrafts } from "./support/no-drafts";

const expense = (id: string, description: string) => ({
  id,
  description,
  category: "food",
  currency: "ZAR",
  amountMinor: 10000,
  occurredOn: "2026-11-20",
  payers: [{ memberId: SAM, amountMinor: 10000 }],
  split: { method: "equal", participants: [] },
  shares: [{ memberId: ME, amountMinor: 5000 }, { memberId: SAM, amountMinor: 5000 }],
  version: 1,
  createdBy: SAM,
  createdAt: "2026-11-20T10:00:00Z",
  updatedAt: "2026-11-20T10:00:00Z",
});

const overviewRoutes = (pages: Record<string, unknown>) =>
  groupRoutes({
    [`GET /groups/${G}/balances`]: () =>
      json(200, { currencies: [{ currency: "ZAR", members: [{ memberId: ME, netMinor: -5000 }, { memberId: SAM, netMinor: 5000 }], transfers: [{ fromMemberId: ME, toMemberId: SAM, amountMinor: 5000 }] }] }),
    [`GET /groups/${G}/table-sessions`]: () => json(200, []),
    [`GET /groups/${G}/recurring`]: () => json(200, []),
    [`GET /groups/${G}/expenses`]: (req) => json(200, pages[new URL(req.url).searchParams.get("cursor") ?? ""]),
  });

const schedule = {
  id: "r1", description: "Rent", category: "rent", currency: "ZAR", amountMinor: 1200000, payers: [{ memberId: ME, amountMinor: 1200000 }],
  split: { method: "equal" as const, participants: [{ memberId: ME, value: null }, { memberId: SAM, value: null }] },
  frequency: "monthly" as const, startsOn: "2026-12-01", endsOn: null, paused: false, nextDueOn: "2026-12-01", lastAddedOn: null, version: 1, createdBy: "user-me",
};

const routes = {
  "(app)/groups/[id]/_layout": GroupLayout,
  "(app)/groups/[id]/index": Overview,
  "(app)/groups/[id]/activity": Activity,
  "(app)/groups/[id]/settle": () => null,
  "(app)/groups/[id]/members": () => null,
};

/** An overview with these balances and, unless told otherwise, one old expense in it. */
const withBalances = (currencies: unknown[], items: unknown[] = [expense("e0", "Old one")]) =>
  groupRoutes({
    [`GET /groups/${G}/balances`]: () => json(200, { currencies, converted: null }),
    [`GET /groups/${G}/table-sessions`]: () => json(200, []),
    [`GET /groups/${G}/recurring`]: () => json(200, []),
    [`GET /groups/${G}/expenses`]: () => json(200, { items, nextCursor: null }),
  });

const pay = (fromMemberId: string, toMemberId: string, amountMinor: number) => ({ fromMemberId, toMemberId, amountMinor });
const iOwe = (amountMinor: number) => ({ currency: "ZAR", members: [{ memberId: ME, netMinor: -amountMinor }, { memberId: SAM, netMinor: amountMinor }], transfers: [pay(ME, SAM, amountMinor)] });
const samOwes = (amountMinor: number) => ({ currency: "ZAR", members: [{ memberId: ME, netMinor: amountMinor }, { memberId: SAM, netMinor: -amountMinor }], transfers: [pay(SAM, ME, amountMinor)] });
const square = { currency: "ZAR", members: [{ memberId: ME, netMinor: 0 }, { memberId: SAM, netMinor: 0 }], transfers: [] };

const open = async (...args: Parameters<typeof withBalances>) => {
  const { client, calls } = fakeLedger(withBalances(...args));
  const { app } = await renderApp(routes, client, `/groups/${G}`);
  const balance = await screen.findByLabelText(/^Your balance:/);
  return { app, calls, balance };
};

test("owing one person is said once: their name, the amount, and no row repeating it", async () => {
  const { balance } = await open([iOwe(5000)]);
  expect(balance.props.accessibilityLabel).toMatch(/^Your balance: you owe R\s50,00$/);
  expect(screen.getAllByText(/owe.* Sam|Sam owes/)).toHaveLength(1);
  expect(screen.getAllByText(/^R\s50,00$/)).toHaveLength(2); // the balance, and my share of the old expense: no row for the debt
});

test("the cat fits the situation", async () => {
  for (const [currencies, items, cat] of [
    [[iOwe(5000)], undefined, "cat-tail"],
    [[samOwes(5000)], undefined, "cat-palm"],
    [[square], undefined, "cat-asleep"],
    [[], [], "cat-box"],
  ] as const) {
    await open([...currencies], items ? [...items] : undefined);
    for (const other of ["cat-tail", "cat-palm", "cat-asleep", "cat-box"]) expect({ other, shown: screen.queryByTestId(other, { includeHiddenElements: true }) !== null }).toEqual({ other, shown: other === cat });
    await screen.unmount();
  }
});

test("an amount too long to sit beside the cat gets the whole line", async () => {
  await open([iOwe(9876543210)]);
  expect(screen.queryByTestId("cat-tail", { includeHiddenElements: true })).toBeNull();
  const amount = screen.getByText(/^R\s98\s765\s432,10$/);
  expect(amount.props).toMatchObject({ numberOfLines: 1, adjustsFontSizeToFit: true });
});

test("Settle up is there when I owe or am owed", async () => {
  const { app } = await open([samOwes(5000)]);
  expect(screen.getByText("from Sam")).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "Settle up" }));
  await waitFor(() => expect(app.getPathname()).toBe(`/groups/${G}/settle`));
});

test("with everyone square there's nothing to settle", async () => {
  await open([square]);
  expect(screen.getByText("Everyone's square")).toBeTruthy();
  expect(screen.getByText("Nobody owes anybody anything.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Settle up" })).toBeNull();
});

test("more than four debts fold up, and open in place", async () => {
  const others = Array.from({ length: 7 }, (_, i) => pay(SAM, `other-${i}`, 100 * (i + 1)));
  const { app } = await open([{ ...square, members: [{ memberId: ME, netMinor: 0 }, { memberId: SAM, netMinor: -2800 }], transfers: others }]);
  expect(screen.getByText("You're square")).toBeTruthy();
  expect(screen.getAllByText("Sam owes Someone")).toHaveLength(4);
  await fireEvent.press(screen.getByRole("button", { name: "and 3 more" }));
  expect(screen.getAllByText("Sam owes Someone")).toHaveLength(7);
  expect(screen.queryByText("and 3 more")).toBeNull();
  expect(app.getPathname()).toBe(`/groups/${G}`);
});

test("a new group offers its first steps", async () => {
  const { app } = await open([], []);
  expect(screen.getByText("Nothing to split yet")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Add the first expense" })).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "Invite people" }));
  await waitFor(() => expect(app.getPathname()).toBe(`/groups/${G}/members`));
});

test("what you're owed in two currencies: one big, the other on the quiet line, both read out", async () => {
  const { balance } = await open([samOwes(5000), { ...samOwes(1200), currency: "EUR" }]);
  expect(balance.props.accessibilityLabel).toMatch(/^Your balance: you're owed R\s50,00 and €\s?12,00$/);
  expect(screen.getByText("You're owed")).toBeTruthy();
  expect(screen.getByText(/^from Sam · and €\s?12,00$/)).toBeTruthy();
});

test("owing and owed in different currencies are a line each", async () => {
  const { balance } = await open([samOwes(5000), { ...iOwe(1200), currency: "EUR" }]);
  expect(balance.props.accessibilityLabel).toMatch(/^Your balance: you're owed R\s50,00, you owe €\s?12,00$/);
  expect(screen.getByText("You owe")).toBeTruthy();
  expect(screen.getByText("You're owed")).toBeTruthy();
});

test("the group's other things to do are round buttons with full names for screen readers", async () => {
  const { client } = fakeLedger(overviewRoutes({ "": { items: [], nextCursor: null } }));
  await renderApp(routes, client, `/groups/${G}`);
  expect(await screen.findByRole("button", { name: "Split a bill at the table" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Who pays?" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Kitty Wrapped" })).toBeTruthy();
  expect(screen.getByText("At the table")).toBeTruthy();
  expect(screen.getByText("Wrapped")).toBeTruthy();
});

test("expenses list loads the next page at the end", async () => {
  const { client, calls } = fakeLedger(
    overviewRoutes({ "": { items: [expense("e1", "Groceries")], nextCursor: "c2" }, c2: { items: [expense("e2", "Petrol")], nextCursor: null } }),
  );
  await renderApp(routes, client, `/groups/${G}`);
  expect(await screen.findByText("Groceries")).toBeTruthy();
  expect(screen.getByText("Your share")).toBeTruthy();
  expect(screen.getAllByText(/^R\s50,00$/)).toHaveLength(2); // the balance, and my share
  await fireEvent.press(screen.getByText("Older expenses"));
  expect(await screen.findByText("Petrol")).toBeTruthy();
  expect(screen.getByText("Groceries")).toBeTruthy(); // appended, not replaced
  expect(screen.queryByText("Older expenses")).toBeNull();
  expect(screen.getAllByText(/^20 Nov/)).toHaveLength(1); // one day, split over two pages, is one card
  expect(calls.filter((c) => c.path.endsWith("/expenses")).map((c) => c.search)).toEqual(["?limit=30", "?cursor=c2&limit=30"]);
});

test("saving a payment from the card reloads the balances", async () => {
  const payment: PlainDraft = {
    intent: "payment",
    groupId: G,
    issues: [],
    members: [
      { id: ME, displayName: "Zee" },
      { id: SAM, displayName: "Sam" },
    ],
    groups: [{ id: G, name: "Flat 4B" }],
    parsed: { kind: "payment", counterpart: "Sam", direction: "i_paid" },
    payment: {
      fromMemberId: ME,
      toMemberId: SAM,
      currency: "ZAR",
      amountMinor: 5000,
      statedAmountMinor: null,
      openItems: [{ expenseId: "e1", description: "Groceries", date: "2026-11-20", openMinor: 5000 }],
      covers: [{ expenseId: "e1", amountMinor: 5000 }],
    },
  };
  const ai: AiClient = { ...noDrafts, parse: async () => ({ draft: payment }), resolve: async () => ({ draft: payment }), ask: async () => ({ error: "unexpected" }) };
  const { client, calls } = fakeLedger({
    ...overviewRoutes({ "": { items: [], nextCursor: null } }),
    [`POST /groups/${G}/settlements`]: () => json(201, {}),
  });
  await renderApp(routes, client, `/groups/${G}`, ai);
  expect(await screen.findByText("You owe Sam")).toBeTruthy();

  await openTellKitty();
  await fireEvent.changeText(screen.getByLabelText("Add an expense or a reminder in a sentence"), "paid Sam for the groceries");
  await fireEvent.press(screen.getByText("Go"));
  await fireEvent.press(await screen.findByText("Save"));

  expect(await screen.findByText("Payment recorded.")).toBeTruthy();
  await waitFor(() => expect(calls.filter((c) => c.method === "GET" && c.path === `/groups/${G}/balances`)).toHaveLength(2));
});

test("a 404 group shows We couldn't find that.", async () => {
  const { client } = fakeLedger({ "GET /me": () => json(200, { id: "user-me", displayName: "Zee", email: null }) });
  await renderApp(routes, client, `/groups/${G}`);
  expect(await screen.findByText("We couldn't find that.")).toBeTruthy();
});

test("a malformed group id shows not found without asking the ledger", async () => {
  const { client, calls } = fakeLedger({});
  await renderApp(routes, client, "/groups/not-a-uuid");
  expect(await screen.findByText("We couldn't find that.")).toBeTruthy();
  expect(calls).toHaveLength(0);
});

describe("Activity", () => {
  const at = (daysAgo: number, hour: number, minute: number) => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysAgo, hour, minute).toISOString(); // this phone's clock
  };
  const line = (id: string, when: string, entityType: string, action: string, after: object) => ({
    id, at: when, actorDisplayName: "Sam", actorUserId: "user-sam", entityType, entityId: id, action, before: null, after,
  });
  const open = async (feed: object[]) => {
    const { client } = fakeLedger(groupRoutes({ [`GET /groups/${G}/activity`]: () => json(200, feed) }));
    await renderApp(routes, client, `/groups/${G}/activity`);
  };

  test("lines go under this phone's days, newest first, each with its time", async () => {
    await open([
      line("a3", at(0, 0, 5), "expense", "updated", { description: "Petrol", amountMinor: 60000, currency: "ZAR" }),
      line("a2", at(1, 23, 50), "settlement", "created", { fromMemberId: SAM, toMemberId: ME, amountMinor: 5000, currency: "ZAR" }),
      { ...line("a1", at(1, 9, 0), "member", "created", { displayName: "Gran", userId: null }), actorDisplayName: "Zee", actorUserId: "user-me" },
    ]);
    const lines = await screen.findAllByTestId("activity-line");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toHaveTextContent(/^Sam changed Petrol, R\s600,00$/);
    expect(lines[1]).toHaveTextContent(/^Sam paid you R\s50,00$/);
    expect(lines[2]).toHaveTextContent("You added Gran"); // your own entries say You
    expect(screen.getAllByRole("header").map((h) => h.props.children)).toEqual(["Flat 4B", "Today", "Yesterday"]);
    for (const time of ["00:05", "23:50", "09:00"]) expect(screen.getByText(time)).toBeTruthy();
  });

  test("a bill's steps in between aren't shown", async () => {
    await open([line("a1", at(0, 9, 0), "table_session", "updated", { status: "locked" })]);
    expect(await screen.findByText("Nothing has happened in this group yet.")).toBeTruthy();
    expect(screen.queryByText("Today")).toBeNull();
  });
});

test("an edited expense shows its new details after a reload", async () => {
  const pages: Record<string, unknown> = { "": { items: [expense("e1", "Groceries")], nextCursor: null } };
  const { client } = fakeLedger(overviewRoutes(pages));
  await renderApp(routes, client, `/groups/${G}`);
  expect(await screen.findByText("Groceries")).toBeTruthy();
  pages[""] = { items: [{ ...expense("e1", "Groceries and wine"), version: 2 }], nextCursor: null };
  await act(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh()); // pull to refresh
  expect(await screen.findByText("Groceries and wine")).toBeTruthy();
});

describe("older expenses already on show", () => {
  const refresh = () => act(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh());
  const openBoth = async () => {
    const pages: Record<string, unknown> = {
      "": { items: [expense("e1", "Groceries")], nextCursor: "c2" },
      c2: { items: [expense("e2", "Petrol"), expense("e3", "Taxi")], nextCursor: "c3" },
      c3: { items: [expense("e4", "Rent")], nextCursor: null },
    };
    const { client } = fakeLedger(overviewRoutes(pages));
    await renderApp(routes, client, `/groups/${G}`);
    await fireEvent.press(await screen.findByText("Older expenses"));
    await screen.findByText("Petrol");
    await fireEvent.press(screen.getByText("Older expenses"));
    await screen.findByText("Rent");
    return pages;
  };

  test("a change to one shows after a reload, and a deleted one goes", async () => {
    const pages = await openBoth();
    pages.c2 = { items: [{ ...expense("e2", "Petrol and tolls"), version: 2 }], nextCursor: "c3" };
    await refresh();
    expect(await screen.findByText("Petrol and tolls")).toBeTruthy();
    expect(screen.queryByText("Petrol")).toBeNull();
    expect(screen.queryByText("Taxi")).toBeNull();
    expect(screen.getByText("Rent")).toBeTruthy(); // as far down as before
  });

  test("if they can't be loaded again they stay, with the reason", async () => {
    const pages = await openBoth();
    pages.c2 = undefined;
    await refresh();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("Petrol")).toBeTruthy();
    expect(screen.getByText("Rent")).toBeTruthy();
  });
});

test("the rough total in one currency is on Settle up, not here", async () => {
  const mixed = {
    currencies: [
      { currency: "EUR", members: [{ memberId: ME, netMinor: -2000 }, { memberId: SAM, netMinor: 2000 }], transfers: [{ fromMemberId: ME, toMemberId: SAM, amountMinor: 2000 }] },
      { currency: "ZAR", members: [{ memberId: ME, netMinor: -5000 }, { memberId: SAM, netMinor: 5000 }], transfers: [{ fromMemberId: ME, toMemberId: SAM, amountMinor: 5000 }] },
    ],
    converted: { currency: "ZAR", members: [{ memberId: ME, netMinor: -43397 }, { memberId: SAM, netMinor: 43397 }], transfers: [], excludedCount: 1 },
  };
  const { client } = fakeLedger(
    groupRoutes({
      [`GET /groups/${G}/balances`]: () => json(200, mixed),
      [`GET /groups/${G}/table-sessions`]: () => json(200, []),
      [`GET /groups/${G}/recurring`]: () => json(200, []),
      [`GET /groups/${G}/expenses`]: () => json(200, { items: [], nextCursor: null }),
    }),
  );
  await renderApp(routes, client, `/groups/${G}`);

  expect(await screen.findByLabelText(/^Your balance/)).toBeTruthy();
  expect(screen.queryByText("About ZAR in total")).toBeNull();
});

test("an expense you paid says You, not your own name", async () => {
  const mine = { ...expense("e1", "Groceries"), payers: [{ memberId: ME, amountMinor: 10000 }] };
  const { client } = fakeLedger(overviewRoutes({ "": { items: [mine], nextCursor: null } }));
  await renderApp(routes, client, `/groups/${G}`);

  expect(await screen.findByText("Groceries")).toBeTruthy();
  expect(screen.getByText(/You paid R\s100,00/)).toBeTruthy();
  expect(screen.queryByText(/Zee paid/)).toBeNull();
});

test("expenses go under their day, newest first", async () => {
  const day = (id: string, what: string, ago: number) => {
    const d = new Date();
    d.setDate(d.getDate() - ago);
    return { ...expense(id, what), occurredOn: localToday(d) };
  };
  await open([iOwe(5000)], [day("a", "Lunch", 0), day("b", "Taxi", 0), day("c", "Dinner", 1)]);
  const text = screen.getAllByText(/^(Today|Yesterday|Lunch|Taxi|Dinner)$/).map((n) => n.props.children);
  expect(text).toEqual(["Today", "Lunch", "Taxi", "Yesterday", "Dinner"]);
});

test("an expense says who paid, and when it isn't mine", async () => {
  const shared = { ...expense("a", "Villa"), payers: [{ memberId: ME, amountMinor: 5000 }, { memberId: SAM, amountMinor: 5000 }] };
  const theirs = { ...expense("b", "Sam's shoes"), shares: [{ memberId: SAM, amountMinor: 10000 }] };
  await open([iOwe(5000)], [shared, theirs]);
  expect(screen.getByText(/^2 people paid R\s100,00$/)).toBeTruthy();
  expect(screen.getByText(/^Sam paid R\s100,00$/)).toBeTruthy();
  expect(screen.getByText("Not involved")).toBeTruthy();
});

test("bills being split and repeating expenses say what they did before", async () => {
  const { client } = fakeLedger({
    ...withBalances([iOwe(5000)]),
    [`GET /groups/${G}/table-sessions`]: () => json(200, [{ id: "t1", title: "Dinner", status: "open", hostedByMe: true }, { id: "t2", title: "Drinks", status: "locked", hostedByMe: false }]),
    [`GET /groups/${G}/recurring`]: () => json(200, [schedule]),
  });
  await renderApp(routes, client, `/groups/${G}`);
  expect(await screen.findByText("Bills being split")).toBeTruthy();
  expect(screen.getByText("open · you're hosting")).toBeTruthy();
  expect(screen.getByText("locked · tap what you had")).toBeTruthy();
  expect(screen.getByText("Repeating")).toBeTruthy();
  expect(screen.getByText(describeSchedule(schedule))).toBeTruthy();
});

test("a foreign expense lists both amounts", async () => {
  const foreign = { ...expense("e1", "Gelato"), currency: "EUR", amountMinor: 4000, convertedAmountMinor: 76795 };
  const { client } = fakeLedger(overviewRoutes({ "": { items: [foreign], nextCursor: null } }));
  await renderApp(routes, client, `/groups/${G}`);

  expect(await screen.findByText("Gelato")).toBeTruthy();
  expect(screen.getByText(/€\s?40,00 · R\s767,95/)).toBeTruthy();
});
