import { fireEvent, screen, waitFor } from "expo-router/testing-library";
import { Text } from "react-native";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import EditExpense from "../src/app/(app)/groups/[id]/expenses/[expenseId]";
import NewExpense from "../src/app/(app)/groups/[id]/expenses/new";
import { budgetFields, budgetProblem, budgetsFor, covers, period, type BudgetOption } from "../src/plans/expenseBudget";
import { fakeLedger, json, type Call, type Handler } from "./support/fake-ledger";
import { budget, G, groupRoutes, ME, planDetail, planList, SAM } from "./support/group";
import { pickDate } from "./support/pick-date";
import { renderApp } from "./support/render-app";

const routes = {
  "(app)/groups/[id]/_layout": GroupLayout,
  "(app)/groups/[id]/index": () => <Text>Group home</Text>,
  "(app)/groups/[id]/expenses/new": NewExpense,
  "(app)/groups/[id]/expenses/[expenseId]": EditExpense,
};

const E = "44444444-4444-4444-8444-444444444444";
const GROC = "a1111111-1111-4111-8111-111111111111";
const TRIP = "a2222222-2222-4222-8222-222222222222";
const SHUT = "a3333333-3333-4333-8333-333333333333";
const NOV = "a4444444-4444-4444-8444-444444444444";
const BILL = "a5555555-5555-4555-8555-555555555555";

const groceries = budget(GROC, "Groceries", "2026-12-01");
const trip = budget(TRIP, "Trip", "2026-11-01", { budgetPeriod: "until", budgetEndsOn: "2027-01-31" });
const shut = budget(SHUT, "Old budget", "2026-12-01", { closed: true });
const november = budget(NOV, "Nov food", "2026-11-01");
const bill = budget(BILL, "Rent", "2026-12-01", { kind: "bill", budgetPeriod: null });

/** The plans each month shows: December's two open budgets (and a closed one and a bill), November's own and the trip. */
const plansByMonth: Handler = (req) => {
  const month = new URL(req.url).searchParams.get("month") ?? "";
  const plans = month === "2026-12" ? [groceries, trip, shut, bill] : month === "2026-11" ? [november, trip] : [];
  return json(200, planList(month, plans));
};

const saved = {
  id: E,
  description: "Dinner",
  category: "food",
  currency: "ZAR",
  amountMinor: 30000,
  occurredOn: "2026-12-10",
  payers: [{ memberId: SAM, amountMinor: 30000 }],
  split: { method: "equal", participants: [{ memberId: ME, value: null }, { memberId: SAM, value: null }] },
  shares: [],
  version: 3,
  createdBy: SAM,
  createdAt: "2026-12-10T10:00:00Z",
  updatedAt: "2026-12-10T10:00:00Z",
  fxRate: null,
  fxRateDate: null,
  fxRateSource: null,
  convertedAmountMinor: null,
  planId: GROC,
};

/** What a new 100,00 "Groceries" on 15 Dec, paid by me and split equally, sends; the tag fields are added per test. */
const newBody = (date = "2026-12-15") => ({
  id: expect.any(String),
  description: "Groceries",
  category: "other",
  currency: "ZAR",
  amountMinor: 10000,
  occurredOn: date,
  payers: [{ memberId: ME, amountMinor: 10000 }],
  split: { method: "equal", participants: [{ memberId: ME, value: null }, { memberId: SAM, value: null }] },
  version: null,
});

/** What saving the Dinner unchanged but for its description sends. */
const editBody = (more: Record<string, unknown> = {}) => ({
  id: E,
  description: "Dinner out",
  category: "food",
  currency: "ZAR",
  amountMinor: 30000,
  occurredOn: "2026-12-10",
  payers: [{ memberId: SAM, amountMinor: 30000 }],
  split: { method: "equal", participants: [{ memberId: ME, value: null }, { memberId: SAM, value: null }] },
  version: 3,
  ...more,
});

const writes = (calls: Call[]) => calls.filter((c) => c.method !== "GET");
const planReads = (calls: Call[]) => calls.filter((c) => c.method === "GET" && c.path === `/groups/${G}/plans`);

async function fillNew(date = "2026-12-15") {
  await fireEvent.changeText(await screen.findByLabelText("What was it for?"), "Groceries");
  await fireEvent.changeText(screen.getByLabelText("Amount"), "100");
  await pickDate("Date", date);
}

async function openEdit(extra: Record<string, Handler> = {}) {
  const ledger = fakeLedger(
    groupRoutes({
      [`GET /groups/${G}/expenses/${E}`]: () => json(200, saved),
      [`GET /groups/${G}/plans`]: plansByMonth,
      [`GET /groups/${G}/plans/${GROC}`]: () => json(200, planDetail(groceries)),
      [`PUT /groups/${G}/expenses/${E}`]: () => json(200, saved),
      ...extra,
    }),
  );
  await renderApp(routes, ledger.client, `/groups/${G}/expenses/${E}`);
  await fireEvent.changeText(await screen.findByDisplayValue("Dinner"), "Dinner out");
  return ledger;
}

describe("a new expense", () => {
  test("offers this month's open budgets with their periods, and sends the one picked, once, only on Save", async () => {
    const { client, calls } = fakeLedger(groupRoutes({ [`GET /groups/${G}/plans`]: plansByMonth, [`POST /groups/${G}/expenses`]: () => json(201, {}) }));
    await renderApp(routes, client, `/groups/${G}/expenses/new`);
    await fillNew();
    await fireEvent.press(await screen.findByLabelText("Budget: None"));

    expect(screen.getByRole("radio", { name: "No budget" }).props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByRole("radio", { name: "Groceries · Dec 2026" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Trip · until 31 Jan 2027" })).toBeTruthy();
    expect(screen.queryByRole("radio", { name: /Old budget/ })).toBeNull(); // closed
    expect(screen.queryByRole("radio", { name: /Rent/ })).toBeNull(); // a bill, not a budget
    expect(screen.queryByRole("radio", { name: "Remove from budget" })).toBeNull(); // nothing to remove
    const reads = planReads(calls);
    expect(reads[reads.length - 1]!.search).toBe("?month=2026-12");

    await fireEvent.press(screen.getByRole("radio", { name: "Groceries · Dec 2026" }));
    expect(screen.getByLabelText("Budget: Groceries")).toBeTruthy();
    expect(writes(calls)).toHaveLength(0);

    await fireEvent.press(screen.getByText(/^Save expense/));
    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(writes(calls)).toHaveLength(1);
    expect(writes(calls)[0]!.body).toEqual({ ...newBody(), planId: GROC, clearPlan: false });
  });

  test("with no budget picked it's sent untagged: no planId, clearPlan false", async () => {
    const { client, calls } = fakeLedger(groupRoutes({ [`GET /groups/${G}/plans`]: plansByMonth, [`POST /groups/${G}/expenses`]: () => json(201, {}) }));
    await renderApp(routes, client, `/groups/${G}/expenses/new`);
    await fillNew();
    expect(await screen.findByLabelText("Budget: None")).toBeTruthy();
    await fireEvent.press(screen.getByText(/^Save expense/));
    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(writes(calls).map((c) => c.body)).toEqual([{ ...newBody(), clearPlan: false }]);
  });

  test("a date the picked budget doesn't cover stops Save until another is picked, never swapped for one", async () => {
    const { client, calls } = fakeLedger(groupRoutes({ [`GET /groups/${G}/plans`]: plansByMonth, [`POST /groups/${G}/expenses`]: () => json(201, {}) }));
    await renderApp(routes, client, `/groups/${G}/expenses/new`);
    await fillNew();
    await fireEvent.press(await screen.findByLabelText("Budget: None"));
    await fireEvent.press(screen.getByRole("radio", { name: "Groceries · Dec 2026" }));

    await pickDate("Date", "2026-11-20");
    expect(await screen.findByText("Groceries doesn't cover 20 Nov 2026. Choose another budget or none.")).toBeTruthy();
    expect(screen.getByLabelText("Budget: Groceries")).toBeTruthy(); // still what was picked
    await fireEvent.press(screen.getByText(/^Save expense/));
    expect(writes(calls)).toHaveLength(0);

    await fireEvent.press(screen.getByLabelText("Budget: Groceries"));
    expect(await screen.findByRole("radio", { name: "Nov food · Nov 2026" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Groceries · Dec 2026" }).props.accessibilityState).toMatchObject({ selected: true });
    await fireEvent.press(screen.getByRole("radio", { name: "Trip · until 31 Jan 2027" }));
    expect(screen.getByLabelText("Budget: Trip")).toBeTruthy();
    await fireEvent.press(screen.getByText(/^Save expense/));
    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(writes(calls).map((c) => c.body)).toEqual([{ ...newBody("2026-11-20"), planId: TRIP, clearPlan: false }]);
  });

  test("a budget closed since it was shown: the ledger's refusal says so, budgets are read again, and the same tag isn't resent", async () => {
    let posts = 0;
    const { client, calls } = fakeLedger(
      groupRoutes({
        [`GET /groups/${G}/plans`]: plansByMonth,
        [`POST /groups/${G}/expenses`]: () => (++posts === 1 ? json(409, { code: "plan_changed" }) : json(201, {})),
      }),
    );
    await renderApp(routes, client, `/groups/${G}/expenses/new`);
    await fillNew();
    await fireEvent.press(await screen.findByLabelText("Budget: None"));
    await fireEvent.press(screen.getByRole("radio", { name: "Groceries · Dec 2026" }));
    const readsBefore = planReads(calls).length;

    await fireEvent.press(screen.getByText(/^Save expense/));
    expect(await screen.findByText("That budget can't take this expense any more. Choose another budget or none.")).toBeTruthy();
    await waitFor(() => expect(planReads(calls).length).toBeGreaterThan(readsBefore));
    await fireEvent.press(screen.getByText(/^Save expense/));
    expect(writes(calls)).toHaveLength(1); // not sent again as it was

    await fireEvent.press(screen.getByLabelText("Budget: Groceries"));
    await fireEvent.press(screen.getByRole("radio", { name: "No budget" }));
    await fireEvent.press(screen.getByText(/^Save expense/));
    expect(await screen.findByText("Group home")).toBeTruthy();
    const sent = writes(calls);
    expect(sent.map((c) => c.body)).toEqual([{ ...newBody(), planId: GROC, clearPlan: false }, { ...newBody(), clearPlan: false }]);
    expect(sent[0]!.body.id).toBe(sent[1]!.body.id); // the same expense, so it can never be made twice
  });

  test("budgets that can't be read leave it untagged and say so", async () => {
    const { client, calls } = fakeLedger(groupRoutes({ [`GET /groups/${G}/plans`]: () => json(503, { code: "unexpected" }), [`POST /groups/${G}/expenses`]: () => json(201, {}) }));
    await renderApp(routes, client, `/groups/${G}/expenses/new`);
    await fillNew();
    await fireEvent.press(await screen.findByLabelText("Budget: None"));
    expect(await screen.findByText("Couldn't get the budgets.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    await fireEvent.press(screen.getByText(/^Save expense/));
    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(writes(calls).map((c) => c.body)).toEqual([{ ...newBody(), clearPlan: false }]);
  });

  test("with no budgets in the group there's no Budget row", async () => {
    const { client, calls } = fakeLedger(groupRoutes({ [`GET /groups/${G}/plans`]: () => json(200, planList("2026-12", [])) }));
    await renderApp(routes, client, `/groups/${G}/expenses/new`);
    await fillNew();
    await waitFor(() => expect(planReads(calls).some((c) => c.search === "?month=2026-12")).toBe(true));
    await waitFor(() => expect(screen.queryByLabelText(/^Budget: /)).toBeNull());
  });
});

describe("editing an expense", () => {
  test("shows its budget and keeps it when nothing is picked: planId left out, clearPlan false", async () => {
    const { calls } = await openEdit();
    expect(await screen.findByLabelText("Budget: Groceries")).toBeTruthy();
    expect(calls.some((c) => c.method === "GET" && c.path === `/groups/${G}/plans/${GROC}`)).toBe(true); // read from this group
    await fireEvent.press(screen.getByText(/^Save changes/));
    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(writes(calls).map((c) => c.body)).toEqual([editBody({ clearPlan: false })]);
  });

  test("changes it to another budget on purpose", async () => {
    const { calls } = await openEdit();
    await fireEvent.press(await screen.findByLabelText("Budget: Groceries"));
    expect(screen.getByRole("radio", { name: "Keep Groceries" }).props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.queryByRole("radio", { name: "Groceries · Dec 2026" })).toBeNull(); // keeping is that choice
    await fireEvent.press(screen.getByRole("radio", { name: "Trip · until 31 Jan 2027" }));
    expect(writes(calls)).toHaveLength(0);
    await fireEvent.press(screen.getByText(/^Save changes/));
    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(writes(calls).map((c) => c.body)).toEqual([editBody({ planId: TRIP, clearPlan: false })]);
  });

  test("removes it only when asked: clearPlan true and no planId", async () => {
    const { calls } = await openEdit();
    await fireEvent.press(await screen.findByLabelText("Budget: Groceries"));
    await fireEvent.press(screen.getByRole("radio", { name: "Remove from budget" }));
    expect(screen.getByLabelText("Budget: None")).toBeTruthy();
    await fireEvent.press(screen.getByText(/^Save changes/));
    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(writes(calls).map((c) => c.body)).toEqual([editBody({ clearPlan: true })]);
  });

  test("picking its own budget again is keeping it", async () => {
    const { calls } = await openEdit();
    await fireEvent.press(await screen.findByLabelText("Budget: Groceries"));
    await fireEvent.press(screen.getByRole("radio", { name: "Trip · until 31 Jan 2027" }));
    await fireEvent.press(screen.getByLabelText("Budget: Trip"));
    await fireEvent.press(screen.getByRole("radio", { name: "Keep Groceries" }));
    await fireEvent.press(screen.getByText(/^Save changes/));
    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(writes(calls).map((c) => c.body)).toEqual([editBody({ clearPlan: false })]);
  });

  test("a budget that can't be read, another group's or gone, is kept as it is and never dropped", async () => {
    const { calls } = await openEdit({
      [`GET /groups/${G}/plans/${GROC}`]: () => json(404, { code: "not_found" }),
      [`GET /groups/${G}/plans`]: () => json(503, { code: "unexpected" }),
    });
    expect(await screen.findByLabelText("Budget: Unchanged")).toBeTruthy();
    expect(screen.getByText("Couldn't check its budget, so it stays as it is.")).toBeTruthy();
    await fireEvent.press(screen.getByText(/^Save changes/));
    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(writes(calls).map((c) => c.body)).toEqual([editBody({ clearPlan: false })]);
  });

  test("the ledger refusing the kept tag says to remove or change it, and doesn't resend it", async () => {
    const { calls } = await openEdit({
      [`GET /groups/${G}/plans/${GROC}`]: () => json(404, { code: "not_found" }),
      [`PUT /groups/${G}/expenses/${E}`]: () => json(400, { code: "plan_tag_invalid" }),
    });
    expect(await screen.findByLabelText("Budget: Unchanged")).toBeTruthy();
    await fireEvent.press(screen.getByText(/^Save changes/));
    expect(await screen.findByText("Its budget can't take this expense any more. Remove it from the budget or choose another.")).toBeTruthy();
    await fireEvent.press(screen.getByText(/^Save changes/));
    expect(writes(calls)).toHaveLength(1);
  });

  test("a closed budget stops Save until it's removed", async () => {
    const { calls } = await openEdit({ [`GET /groups/${G}/plans/${GROC}`]: () => json(200, planDetail({ ...groceries, closed: true })) });
    expect(await screen.findByText("Groceries was closed. Remove it from the budget or choose another.")).toBeTruthy();
    await fireEvent.press(screen.getByText(/^Save changes/));
    expect(writes(calls)).toHaveLength(0);
    await fireEvent.press(screen.getByLabelText("Budget: Groceries"));
    await fireEvent.press(screen.getByRole("radio", { name: "Remove from budget" }));
    await fireEvent.press(screen.getByText(/^Save changes/));
    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(writes(calls).map((c) => c.body)).toEqual([editBody({ clearPlan: true })]);
  });

  test("moving it to a date its budget doesn't cover stops Save, rather than drop the tag", async () => {
    const { calls } = await openEdit();
    expect(await screen.findByLabelText("Budget: Groceries")).toBeTruthy();
    await pickDate("Date", "2027-01-05");
    expect(await screen.findByText("Groceries doesn't cover 5 Jan 2027. Remove it from the budget or choose another.")).toBeTruthy();
    await fireEvent.press(screen.getByText(/^Save changes/));
    expect(writes(calls)).toHaveLength(0);
  });
});

describe("the ledger's date rules", () => {
  const monthly: BudgetOption = { id: GROC, groupId: G, title: "Groceries", period: "monthly", startsOn: "2026-12-01", endsOn: null };
  const until: BudgetOption = { id: TRIP, groupId: G, title: "Trip", period: "until", startsOn: "2026-11-01", endsOn: "2027-01-31" };

  test("a monthly budget covers its own month only; an until budget every date to its end, inclusive", () => {
    expect([covers(monthly, "2026-11-30"), covers(monthly, "2026-12-01"), covers(monthly, "2026-12-31"), covers(monthly, "2027-01-01")]).toEqual([false, true, true, false]);
    expect([covers(until, "2026-10-01"), covers(until, "2027-01-31"), covers(until, "2027-02-01")]).toEqual([true, true, false]);
    expect(covers(monthly, "2026-12-1")).toBe(false);
    expect([period(monthly), period(until)]).toEqual(["Dec 2026", "until 31 Jan 2027"]);
  });

  test("only open budgets covering the date are offered", () => {
    expect(budgetsFor([groceries, trip, shut, bill, november], G, "2026-12-15").map((b) => b.id)).toEqual([GROC, TRIP]);
  });

  test("the body never carries planId and clearPlan together, and removes only a tag that's there", () => {
    const current = { id: GROC, read: "open" as const, budget: monthly };
    expect(budgetFields({ kind: "keep" }, current)).toEqual({ clearPlan: false });
    expect(budgetFields({ kind: "set", budget: until }, current)).toEqual({ planId: TRIP, clearPlan: false });
    expect(budgetFields({ kind: "set", budget: monthly }, current)).toEqual({ clearPlan: false });
    expect(budgetFields({ kind: "clear" }, current)).toEqual({ clearPlan: true });
    expect(budgetFields({ kind: "clear" }, null)).toEqual({ clearPlan: false });
  });

  test("a budget carried over from another group is refused before sending", () => {
    const foreign = { ...until, groupId: "99999999-9999-4999-8999-999999999999" };
    expect(budgetProblem({ choice: { kind: "set", budget: foreign }, current: null, date: "2026-12-15", groupId: G, refusedId: null }))
      .toBe("That budget belongs to another group. Choose one of this group's budgets or none.");
  });
});
