import { act, fireEvent, screen, within } from "expo-router/testing-library";
import { router } from "expo-router";
import { Alert, ScrollView, StyleSheet, Text } from "react-native";
import { groupColour } from "@kitty/core";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import EditExpense from "../src/app/(app)/groups/[id]/expenses/[expenseId]";
import NewExpense from "../src/app/(app)/groups/[id]/expenses/new";
import { sizeToFit } from "../src/components/FormPage";
import { handOverDraft } from "../src/plain-entry/handOver";
import { fakeLedger, json } from "./support/fake-ledger";
import { G, groupRoutes, household, ME, SAM } from "./support/group";
import { fakeKeyboard } from "./support/keyboard";
import { pickDate } from "./support/pick-date";
import { renderApp } from "./support/render-app";

const routes = {
  "(app)/groups/[id]/_layout": GroupLayout,
  "(app)/groups/[id]/index": () => <Text>Group home</Text>,
  "(app)/groups/[id]/expenses/new": NewExpense,
  "(app)/groups/[id]/expenses/[expenseId]": EditExpense,
};

const E = "44444444-4444-4444-8444-444444444444";
const UNEXPECTED = require("@kitty/core").errorMessage("unexpected");
const saved = {
  id: E,
  description: "Dinner",
  category: "food",
  currency: "ZAR",
  amountMinor: 30000,
  occurredOn: "2026-11-20",
  payers: [{ memberId: SAM, amountMinor: 30000 }],
  split: { method: "equal", participants: [{ memberId: ME, value: null }, { memberId: SAM, value: null }] },
  shares: [],
  version: 3,
  createdBy: SAM,
  createdAt: "2026-11-20T10:00:00Z",
  updatedAt: "2026-11-20T10:00:00Z",
};

async function fillNew() {
  await fireEvent.changeText(await screen.findByLabelText("What was it for?"), "Groceries");
  await fireEvent.changeText(screen.getByLabelText("Amount"), "100");
}

// A dropped connection now queues the expense (phase 6a: test/offline-save.test.tsx); a 5xx still shows here, and the
// retry must replay the same key.
test("retrying after a 5xx reuses the same Idempotency-Key", async () => {
  let attempts = 0;
  const { client, calls } = fakeLedger(
    groupRoutes({
      [`POST /groups/${G}/expenses`]: () => {
        attempts++;
        if (attempts === 1) return json(503, { code: "unexpected" });
        return json(201, {});
      },
    }),
  );
  const { app } = await renderApp(routes, client, `/groups/${G}/expenses/new`);
  await fillNew();
  await fireEvent.press(screen.getByText(/^Save expense/));
  expect(await screen.findByText(UNEXPECTED)).toBeTruthy();
  await fireEvent.press(screen.getByText(/^Save expense/));
  expect(await screen.findByText("Group home")).toBeTruthy();
  expect(app.getPathname()).toBe(`/groups/${G}`);

  const posts = calls.filter((c) => c.method === "POST");
  expect(posts).toHaveLength(2);
  expect(posts[0]!.headers.get("Idempotency-Key")).toBe(posts[1]!.headers.get("Idempotency-Key"));
  expect(posts[0]!.body.id).toBe(posts[1]!.body.id);
  expect(posts[1]!.body).toMatchObject({ description: "Groceries", amountMinor: 10000, currency: "ZAR", payers: [{ memberId: ME, amountMinor: 10000 }], split: { method: "equal" } });
});

test("an exact split that doesn't add up shows the split_sum_mismatch message before sending", async () => {
  const { client, calls } = fakeLedger(groupRoutes());
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  await fillNew();
  await fireEvent.press(screen.getByText("Amounts"));
  await fireEvent.changeText(screen.getByLabelText("You amount"), "30");
  await fireEvent.changeText(screen.getByLabelText("Sam amount"), "30");
  expect(await screen.findByText("The split must add up to the total.")).toBeTruthy();
  await fireEvent.press(screen.getByText(/^Save expense/));
  expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
});

test("editing sends the version and shows version_conflict text on 409", async () => {
  const { client, calls } = fakeLedger(
    groupRoutes({
      [`GET /groups/${G}/expenses/${E}`]: () => json(200, saved),
      [`PUT /groups/${G}/expenses/${E}`]: () => json(409, { code: "version_conflict" }),
    }),
  );
  await renderApp(routes, client, `/groups/${G}/expenses/${E}`);
  expect(await screen.findByDisplayValue("Dinner")).toBeTruthy();
  expect(screen.getByDisplayValue("300,00")).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText("What was it for?"), "Dinner out");
  await fireEvent.press(screen.getByText(/^Save changes/));
  expect(await screen.findByText("Someone else changed this expense. Reload to see their version.")).toBeTruthy();
  const put = calls.find((c) => c.method === "PUT")!;
  expect(put.body).toMatchObject({ id: E, version: 3, description: "Dinner out", payers: [{ memberId: SAM, amountMinor: 30000 }] });
});

test("delete asks for confirmation and returns to the group", async () => {
  const alert = jest.spyOn(Alert, "alert");
  const { client, calls } = fakeLedger(
    groupRoutes({
      [`GET /groups/${G}/expenses/${E}`]: () => json(200, saved),
      [`DELETE /groups/${G}/expenses/${E}`]: () => json(204),
    }),
  );
  const { app } = await renderApp(routes, client, `/groups/${G}/expenses/${E}`);
  await fireEvent.press(await screen.findByText("Delete expense"));
  expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(0); // nothing until confirmed

  const buttons = alert.mock.calls[0]![2]!;
  await act(async () => buttons.find((b) => b.style === "destructive")!.onPress!());
  expect(await screen.findByText("Group home")).toBeTruthy();
  expect(app.getPathname()).toBe(`/groups/${G}`);
  expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
  alert.mockRestore();
});

test("editing keeps Save below the scrolling part, and Delete at the end of it", async () => {
  const { client } = fakeLedger(groupRoutes({ [`GET /groups/${G}/expenses/${E}`]: () => json(200, saved) }));
  await renderApp(routes, client, `/groups/${G}/expenses/${E}`);
  expect(await screen.findByText("Edit expense")).toBeTruthy();
  const form = within(screen.getByTestId("form-fields"));
  expect(form.queryByText(/^Save changes/)).toBeNull();
  expect(screen.getByText(/^Save changes/)).toBeTruthy();
  expect(form.getByText("Delete expense")).toBeTruthy();
});

test("an itemized expense is shown read-only with delete", async () => {
  const { client } = fakeLedger(groupRoutes({ [`GET /groups/${G}/expenses/${E}`]: () => json(200, { ...saved, split: { method: "itemized", participants: [] } }) }));
  await renderApp(routes, client, `/groups/${G}/expenses/${E}`);
  expect(await screen.findByText(/split item by item at the table/)).toBeTruthy();
  expect(screen.queryByText(/^Save changes/)).toBeNull();
  expect(screen.getByText("Delete expense")).toBeTruthy();
});

describe("foreign currency", () => {
  const ecb = () => json(200, { rate: "19.1987", rateDate: "2026-11-20", source: "ecb" });

  async function fillForeign() {
    await fillNew();
    await fireEvent.press(screen.getByLabelText("Currency: ZAR"));
    await fireEvent.press(screen.getByText("EUR"));
    await fireEvent.changeText(screen.getByLabelText("Amount"), "40");
  }

  test("shows the ECB rate and converted amount for a foreign currency", async () => {
    const { client, calls } = fakeLedger(groupRoutes({ [`GET /groups/${G}/fx-rate`]: ecb }));
    await renderApp(routes, client, `/groups/${G}/expenses/new`);
    await fillForeign();

    expect(await screen.findByText("1 EUR = 19.1987 ZAR · ECB, 20 Nov 2026")).toBeTruthy();
    expect(screen.getByText(/^≈ R\s767,95$/)).toBeTruthy();
    expect(calls.find((c) => c.path === `/groups/${G}/fx-rate`)!.search).toMatch(/currency=EUR/);
  });

  test("saving without editing the rate sends no fxRate", async () => {
    const { client, calls } = fakeLedger(groupRoutes({ [`GET /groups/${G}/fx-rate`]: ecb, [`POST /groups/${G}/expenses`]: () => json(201, {}) }));
    await renderApp(routes, client, `/groups/${G}/expenses/new`);
    await fillForeign();
    await screen.findByText("1 EUR = 19.1987 ZAR · ECB, 20 Nov 2026");
    await fireEvent.press(screen.getByText(/^Save expense/));

    expect(await screen.findByText("Group home")).toBeTruthy();
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.body.currency).toBe("EUR");
    expect(post.body).not.toHaveProperty("fxRate");
  });

  test("an edited rate is sent", async () => {
    const { client, calls } = fakeLedger(groupRoutes({ [`GET /groups/${G}/fx-rate`]: ecb, [`POST /groups/${G}/expenses`]: () => json(201, {}) }));
    await renderApp(routes, client, `/groups/${G}/expenses/new`);
    await fillForeign();
    await fireEvent.changeText(await screen.findByLabelText(/^Edit rate/), "19.50");
    await fireEvent.press(screen.getByText(/^Save expense/));

    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(calls.find((c) => c.method === "POST")!.body.fxRate).toBe("19.5");
  });

  test("rate fetch failure still lets you save", async () => {
    const { client } = fakeLedger(
      groupRoutes({
        [`GET /groups/${G}/fx-rate`]: () => json(503, { code: "fx_rate_unavailable" }),
        [`POST /groups/${G}/expenses`]: () => json(201, {}),
      }),
    );
    await renderApp(routes, client, `/groups/${G}/expenses/new`);
    await fillForeign();

    expect(await screen.findByText("Couldn't get the ECB rate. Type it below, or save and add it later.")).toBeTruthy();
    await fireEvent.press(screen.getByText(/^Save expense/));
    expect(await screen.findByText("Group home")).toBeTruthy();
  });
});

test("roulette's winner starts as the payer", async () => {
  const { client, calls } = fakeLedger(groupRoutes({ [`POST /groups/${G}/expenses`]: () => json(201, {}) }));
  await renderApp(routes, client, `/groups/${G}/expenses/new?payer=${SAM}`);
  await fillNew();
  await fireEvent.press(screen.getByText(/^Save expense/));
  expect(await screen.findByText("Group home")).toBeTruthy();
  expect(calls.find((c) => c.method === "POST")!.body.payers).toEqual([{ memberId: SAM, amountMinor: 10000 }]);
});

test("Date, Category and Repeat say what's chosen, and open in place", async () => {
  // Keep the phone's local day and the South African accounting day aligned for the Today label.
  const noon = new Date("2026-12-15T12:00:00Z");
  const now = new Date(noon.getTime() + noon.getTimezoneOffset() * 30_000);
  jest.useFakeTimers({ now, advanceTimers: true });
  try {
    const { client } = fakeLedger(groupRoutes());
    await renderApp(routes, client, `/groups/${G}/expenses/new`);
    expect((await screen.findByLabelText("Date")).props.accessibilityValue.text).toMatch(/^Today, /);
    expect(screen.getByLabelText("Repeat: Doesn't repeat")).toBeTruthy();
    expect(screen.queryByText("Groceries")).toBeNull();

    await fireEvent.press(screen.getByLabelText("Category: Other"));
    expect(screen.getByLabelText("Category: Other").props.accessibilityState).toMatchObject({ expanded: true });
    await fireEvent.press(screen.getByRole("radio", { name: "Groceries" }));
    expect(screen.getByLabelText("Category: Groceries").props.accessibilityState).toMatchObject({ expanded: false });
    expect(screen.queryByRole("radio", { name: "Transport" })).toBeNull();

    await fireEvent.press(screen.getByLabelText("Category: Groceries"));
    await fireEvent.press(screen.getByLabelText("Repeat: Doesn't repeat"));
    expect(screen.getByRole("radio", { name: "Every month" })).toBeTruthy();
    expect(screen.queryByRole("radio", { name: "Transport" })).toBeNull(); // one open at a time
  } finally {
    jest.useRealTimers();
  }
});

test("opening the choices at the end scrolls them into view, once", async () => {
  const { client } = fakeLedger(groupRoutes());
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  const form = await screen.findByTestId("form-fields");
  const toEnd = jest.spyOn(ScrollView.prototype as unknown as { scrollToEnd: () => void }, "scrollToEnd").mockImplementation(() => {});
  await fireEvent(form, "contentSizeChange", 400, 900);
  expect(toEnd).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByLabelText("Repeat: Doesn't repeat"));
  await fireEvent(screen.getByTestId("form-fields"), "contentSizeChange", 400, 1000);
  expect(toEnd).toHaveBeenCalledTimes(1);
  await fireEvent(screen.getByTestId("form-fields"), "contentSizeChange", 400, 1050); // a problem, a rate…: leave the page alone
  expect(toEnd).toHaveBeenCalledTimes(1);
  toEnd.mockRestore();
});

test("the icon follows the category", async () => {
  const { client } = fakeLedger(groupRoutes({ [`GET /groups/${G}/expenses/${E}`]: () => json(200, saved) }));
  await renderApp(routes, client, `/groups/${G}/expenses/${E}`);
  expect(await screen.findByTestId("what-icon-food")).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("Category: Food"));
  await fireEvent.press(screen.getByRole("radio", { name: "Transport" }));
  expect(screen.getByTestId("what-icon-transport")).toBeTruthy();
  expect(screen.queryByTestId("what-icon-food")).toBeNull();
});

test("currency is a pill that opens the list", async () => {
  const { client } = fakeLedger(groupRoutes({ [`GET /groups/${G}/fx-rate`]: () => json(503, { code: "fx_rate_unavailable" }) }));
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  await fireEvent.press(await screen.findByLabelText("Currency: ZAR"));
  await fireEvent.press(screen.getByRole("radio", { name: "EUR" }));
  expect(screen.getByLabelText("Currency: EUR")).toBeTruthy();
  expect(screen.queryByRole("radio", { name: "GBP" })).toBeNull(); // folded away again
});

test("a saved amount opens with a comma, and saving it unchanged sends the same cents", async () => {
  const exact = { method: "exact", participants: [{ memberId: ME, value: 12050 }, { memberId: SAM, value: 17950 }] };
  const { client, calls } = fakeLedger(
    groupRoutes({
      [`GET /groups/${G}/expenses/${E}`]: () => json(200, { ...saved, split: exact }),
      [`PUT /groups/${G}/expenses/${E}`]: () => json(200, saved),
    }),
  );
  await renderApp(routes, client, `/groups/${G}/expenses/${E}`);
  expect((await screen.findByLabelText("Amount")).props.value).toBe("300,00");
  expect(screen.getByLabelText("You amount").props.value).toBe("120,50");
  expect(screen.getByLabelText("Sam amount").props.value).toBe("179,50");
  await fireEvent.press(screen.getByText(/^Save changes/));
  expect(await screen.findByText("Group home")).toBeTruthy();
  expect(calls.find((c) => c.method === "PUT")!.body).toMatchObject({ amountMinor: 30000, split: exact });
});

test("the keyboard opens on the amount of a new expense, and not of a saved one", async () => {
  const { client } = fakeLedger(groupRoutes({ [`GET /groups/${G}/expenses/${E}`]: () => json(200, saved) }));
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  expect((await screen.findByLabelText("Amount")).props.autoFocus).toBe(true);
  await act(async () => router.replace(`/groups/${G}/expenses/${E}`));
  expect(await screen.findByDisplayValue("Dinner")).toBeTruthy();
  expect(screen.getByLabelText("Amount").props.autoFocus).toBe(false);
});

test("a long amount shrinks to fit, and never below a readable size", () => {
  expect(sizeToFit("R640,00", 300)).toBe(50);
  const long = sizeToFit("R1234567,89", 200);
  expect(long).toBeLessThan(50);
  expect(long).toBeGreaterThanOrEqual(22);
  expect(sizeToFit("R".padEnd(60, "9"), 200)).toBe(22);
});

test("a repeat can have an end date, and lose it", async () => {
  const { client, calls } = fakeLedger(groupRoutes({ [`POST /groups/${G}/recurring`]: () => json(201, {}) }));
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  await fillNew();
  expect(screen.queryByLabelText("Ends (optional)")).toBeNull();
  await fireEvent.press(screen.getByLabelText("Repeat: Doesn't repeat"));
  await fireEvent.press(screen.getByRole("radio", { name: "Every month" }));
  expect(screen.getByLabelText("Repeat: Every month").props.accessibilityState).toMatchObject({ expanded: false });
  // The picker only shows the year for a date outside the current year.
  const nextYear = new Date().getFullYear() + 1;
  await pickDate("Ends (optional)", `${nextYear}-06-01`);
  expect(screen.getByText(`1 Jun ${nextYear}`)).toBeTruthy();
  await fireEvent.press(screen.getByText("Clear"));
  await fireEvent.press(screen.getByText(/^Save expense/));
  expect(await screen.findByText("Group home")).toBeTruthy();
  expect(calls.find((c) => c.method === "POST")!.body).toMatchObject({ frequency: "monthly", endsOn: null });
});

test("a problem shows above Save, in today's words", async () => {
  const { client } = fakeLedger(groupRoutes());
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  await fireEvent.changeText(await screen.findByLabelText("Amount"), "100");
  expect(screen.getByText("Say what it was for.")).toBeTruthy();
  expect(within(screen.getByTestId("form-fields")).queryByText("Say what it was for.")).toBeNull();
});

test("who paid is picked by face", async () => {
  const { client, calls } = fakeLedger(groupRoutes({ [`POST /groups/${G}/expenses`]: () => json(201, {}) }));
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  await fillNew();
  const paidBy = within(screen.getByLabelText("Paid by"));
  expect(paidBy.getByRole("radio", { name: "You" }).props.accessibilityState).toMatchObject({ selected: true });
  await fireEvent.press(paidBy.getByRole("radio", { name: "Sam" }));
  await fireEvent.press(screen.getByText(/^Save expense/));
  expect(await screen.findByText("Group home")).toBeTruthy();
  expect(calls.find((c) => c.method === "POST")!.body.payers).toEqual([{ memberId: SAM, amountMinor: 10000 }]);
});

test("by percent, a screen reader hears what each person owes", async () => {
  const { client } = fakeLedger(groupRoutes());
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  await fillNew();
  await fireEvent.press(screen.getByText("Percent"));
  await fireEvent.changeText(screen.getByLabelText("You %"), "30");
  await fireEvent.changeText(screen.getByLabelText("Sam %"), "70");
  expect(screen.getByRole("checkbox", { name: "Sam" }).props.accessibilityValue.text).toMatch(/^R\s70,00$/);
});

test("a typed amount's box grows with it", async () => {
  const { client } = fakeLedger(groupRoutes());
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  await fillNew();
  await fireEvent.press(screen.getByText("Amounts"));
  const box = StyleSheet.flatten(screen.getByLabelText("Sam amount").props.style);
  expect(box.width).toBeUndefined();
  expect(box.minWidth).toBeGreaterThanOrEqual(96);
});

test("leaving someone out of the split moves the shares", async () => {
  const { client, calls } = fakeLedger(groupRoutes({ [`POST /groups/${G}/expenses`]: () => json(201, {}) }));
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  await fillNew();
  expect(screen.getAllByText(/^R\s50,00$/)).toHaveLength(2);
  await fireEvent.press(screen.getByRole("checkbox", { name: "Sam" }));
  expect(screen.queryByText(/^R\s50,00$/)).toBeNull();
  expect(screen.getByText(/^R\s100,00$/)).toBeTruthy();
  await fireEvent.press(screen.getByText(/^Save expense/));
  expect(await screen.findByText("Group home")).toBeTruthy();
  expect(calls.find((c) => c.method === "POST")!.body.split.participants).toEqual([{ memberId: ME, value: null }]);
});

test("the × closes the form without saving", async () => {
  const { client, calls } = fakeLedger(groupRoutes());
  const { app } = await renderApp(routes, client, `/groups/${G}/expenses/new`);
  await fillNew();
  await fireEvent.press(screen.getByRole("button", { name: "Close" }));
  expect(await screen.findByText("Group home")).toBeTruthy();
  expect(app.getPathname()).toBe(`/groups/${G}`); // opened from a link, there's nothing behind it: the group
  expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
});

test("the top wears the group's colour", async () => {
  const { client } = fakeLedger(groupRoutes());
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  expect(await screen.findByTestId("form-band")).toHaveStyle({ backgroundColor: groupColour({ id: G }).light.band });
});

test("on a new expense, Save stays on screen below the scrolling form", async () => {
  const { client } = fakeLedger(groupRoutes());
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  const form = await screen.findByTestId("form-fields");
  expect(within(form).queryByText(/^Save expense/)).toBeNull();
  expect(screen.getByText(/^Save expense/)).toBeTruthy();
});

test("Save stays above the keyboard", async () => {
  const keyboard = fakeKeyboard();
  const { client } = fakeLedger(groupRoutes());
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  await fireEvent(await screen.findByTestId("form-page"), "layout", { nativeEvent: { layout: { height: 800 } } });
  const room = () => StyleSheet.flatten(screen.getByTestId("form-button").props.style).paddingBottom as number;
  const atRest = room();
  await keyboard.up(500);
  expect(room()).toBe(atRest + 300);
  await keyboard.down();
  expect(room()).toBe(atRest);
});

describe("the split a new expense starts with", () => {
  const way = (name: string) => within(screen.getByLabelText("Split")).getByRole("radio", { name }).props.accessibilityState.selected;
  const part = (name: string) => screen.getByRole("checkbox", { name }).props.accessibilityValue?.text;
  const posted = (calls: { method: string; body: any }[]) => calls.filter((c) => c.method !== "GET").map((c) => c.body.split);

  test("a household's is whole shares, 1 each, with each person's exact part named before anything is saved", async () => {
    const { client, calls } = fakeLedger(groupRoutes({ [`POST /groups/${G}/expenses`]: () => json(201, {}) }, household));
    await renderApp(routes, client, `/groups/${G}/expenses/new`);
    await fillNew();
    expect(way("Shares")).toBe(true);
    expect(screen.getByLabelText("You shares").props.value).toBe("1");
    expect(screen.getByLabelText("Sam shares").props.value).toBe("1");
    expect(part("You")).toMatch(/^R\s50,00$/);
    expect(part("Sam")).toMatch(/^R\s50,00$/);

    await fireEvent.changeText(screen.getByLabelText("Sam shares"), "3");
    expect(part("You")).toMatch(/^R\s25,00$/);
    expect(part("Sam")).toMatch(/^R\s75,00$/);
    expect(posted(calls)).toEqual([]); // nothing until Save

    await fireEvent.press(screen.getByText(/^Save expense/));
    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(posted(calls)).toEqual([{ method: "shares", participants: [{ memberId: ME, value: 1 }, { memberId: SAM, value: 3 }] }]);
  });

  test("a household's changed to equal stays equal", async () => {
    const { client, calls } = fakeLedger(groupRoutes({ [`POST /groups/${G}/expenses`]: () => json(201, {}) }, household));
    await renderApp(routes, client, `/groups/${G}/expenses/new`);
    await fillNew();
    await fireEvent.press(screen.getByText("Equally"));
    await fireEvent.changeText(screen.getByLabelText("Amount"), "120");
    expect(way("Equally")).toBe(true);
    await fireEvent.press(screen.getByText(/^Save expense/));
    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(posted(calls)).toEqual([{ method: "equal", participants: [{ memberId: ME, value: null }, { memberId: SAM, value: null }] }]);
  });

  test("a casual group's is equal", async () => {
    const { client, calls } = fakeLedger(groupRoutes({ [`POST /groups/${G}/expenses`]: () => json(201, {}) }));
    await renderApp(routes, client, `/groups/${G}/expenses/new`);
    await fillNew();
    expect(way("Equally")).toBe(true);
    await fireEvent.press(screen.getByText(/^Save expense/));
    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(posted(calls)).toEqual([{ method: "equal", participants: [{ memberId: ME, value: null }, { memberId: SAM, value: null }] }]);
  });

  test("a household's saved expense keeps its own split", async () => {
    const { client } = fakeLedger(groupRoutes({ [`GET /groups/${G}/expenses/${E}`]: () => json(200, saved) }, household));
    await renderApp(routes, client, `/groups/${G}/expenses/${E}`);
    expect(await screen.findByDisplayValue("Dinner")).toBeTruthy();
    expect(way("Equally")).toBe(true);
    expect(screen.queryByLabelText("Sam shares")).toBeNull();
  });

  test("a household's draft from a sentence keeps the split it was read with", async () => {
    handOverDraft({
      intent: "expense",
      groupId: G,
      expense: {
        description: "Pizza", category: "food", currency: "ZAR", amountMinor: 20000, occurredOn: "2026-12-12", payerMemberId: ME, split: "equal",
        participants: [{ memberId: ME, name: "Zee", amountMinor: null }, { memberId: SAM, name: "Sam", amountMinor: null }],
      },
      issues: [],
      members: [{ id: ME, displayName: "Zee" }, { id: SAM, displayName: "Sam" }],
      groups: [],
      parsed: null,
    });
    const { client } = fakeLedger(groupRoutes({}, household));
    await renderApp(routes, client, `/groups/${G}/expenses/new?draft=1`);
    expect(await screen.findByDisplayValue("Pizza")).toBeTruthy();
    expect(way("Equally")).toBe(true);
  });
});

test.each([
  ["2027-12-31T21:59:00Z", "2027-12-31"],
  ["2027-12-31T22:00:00Z", "2028-01-01"],
])("a new expense at %s is dated the South African day, %s", async (now, day) => {
  jest.useFakeTimers({ now: new Date(now), advanceTimers: true });
  try {
    const { client, calls } = fakeLedger(groupRoutes({ [`POST /groups/${G}/expenses`]: () => json(201, {}) }));
    await renderApp(routes, client, `/groups/${G}/expenses/new`);
    await fillNew();
    await fireEvent.press(screen.getByText(/^Save expense/));
    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(calls.find((c) => c.method === "POST")!.body.occurredOn).toBe(day);
  } finally {
    jest.useRealTimers();
  }
});

test("the date is chosen from a calendar", async () => {
  const { client, calls } = fakeLedger(groupRoutes({ [`POST /groups/${G}/expenses`]: () => json(201, {}) }));
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  await fillNew();
  await pickDate("Date", "2026-11-02");
  expect(screen.getByText(/^2 Nov/)).toBeTruthy();
  await fireEvent.press(screen.getByText(/^Save expense/));
  expect(await screen.findByText("Group home")).toBeTruthy();
  expect(calls.find((c) => c.method === "POST")!.body).toMatchObject({ occurredOn: "2026-11-02" });
});
