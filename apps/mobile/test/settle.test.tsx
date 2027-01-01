import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import { Alert, StyleSheet } from "react-native";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import Settle from "../src/app/(app)/groups/[id]/settle";
import { light } from "../src/theme";
import { fakeLedger, json } from "./support/fake-ledger";
import { G, groupRoutes, ME, SAM } from "./support/group";
import { renderApp } from "./support/render-app";

const routes = { "(app)/groups/[id]/_layout": GroupLayout, "(app)/groups/[id]/settle": Settle };

const owing = { currencies: [{ currency: "ZAR", members: [], transfers: [{ fromMemberId: ME, toMemberId: SAM, amountMinor: 5000 }] }] };
const settled = { currencies: [{ currency: "ZAR", members: [], transfers: [] }] };

const P = "66666666-6666-4666-8666-666666666666";
const payment = {
  payment: {
    id: P, fromMemberId: ME, toMemberId: SAM, currency: "ZAR", amountMinor: 2500, createdBy: ME, createdAt: "2026-11-20T10:00:00Z",
    fxRate: null, fxRateDate: null, fxRateSource: null, convertedAmountMinor: null, paidInGroupCurrency: false,
    covers: [{ expenseId: "e-uber", amountMinor: 2500 }],
  },
  from: "Zee",
  to: "Sam",
  date: "2026-11-20",
  covers: [{ expenseId: "e-uber", description: "Uber", amount: { currency: "ZAR", minor: 2500, text: "" } }],
};

test("suggested transfer shows amount and the payee's payment details", async () => {
  const { client } = fakeLedger(groupRoutes({ [`GET /groups/${G}/balances`]: () => json(200, owing) }));
  await renderApp(routes, client, `/groups/${G}/settle`);
  expect(await screen.findByText("You pay Sam")).toBeTruthy();
  expect(screen.getByText(/^R\s50,00$/)).toBeTruthy();
  expect(screen.getByLabelText(/^You pay Sam R\s50,00$/)).toBeTruthy(); // one thing to a screen reader
  expect(screen.getByText("FNB 123")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Copy payment details" })).toBeTruthy();
});

test("marking paid records a settlement and refreshes balances", async () => {
  let paid = false;
  const { client, calls } = fakeLedger(
    groupRoutes({
      [`GET /groups/${G}/balances`]: () => json(200, paid ? settled : owing),
      [`POST /groups/${G}/settlements`]: () => {
        paid = true;
        return json(201, {});
      },
    }),
  );
  await renderApp(routes, client, `/groups/${G}/settle`);
  await fireEvent.press(await screen.findByText("Mark as paid"));
  expect(await screen.findByTestId("paid-stamp")).toBeTruthy();
  expect(await screen.findByText("Nobody owes anybody anything.", {}, { timeout: 4000 })).toBeTruthy();
  const post = calls.find((c) => c.method === "POST")!;
  expect(post.body).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), fromMemberId: ME, toMemberId: SAM, currency: "ZAR", amountMinor: 5000, paidInGroupCurrency: false });
  expect(post.headers.get("Idempotency-Key")).toBeTruthy();
});

test("a payee without details says so", async () => {
  const toMe = { currencies: [{ currency: "ZAR", members: [], transfers: [{ fromMemberId: SAM, toMemberId: ME, amountMinor: 700 }] }] };
  const { client } = fakeLedger(groupRoutes({ [`GET /groups/${G}/balances`]: () => json(200, toMe) }));
  await renderApp(routes, client, `/groups/${G}/settle`);
  expect(await screen.findByText("Sam pays you")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Copy payment details" })).toBeNull(); // your own details aren't shown to you
});

test("only payments I make have the orange button", async () => {
  const both = {
    currencies: [
      { currency: "ZAR", members: [], transfers: [{ fromMemberId: ME, toMemberId: SAM, amountMinor: 5000 }] },
      { currency: "EUR", members: [], transfers: [{ fromMemberId: SAM, toMemberId: ME, amountMinor: 700 }] },
    ],
  };
  const { client } = fakeLedger(groupRoutes({ [`GET /groups/${G}/balances`]: () => json(200, both) }));
  await renderApp(routes, client, `/groups/${G}/settle`);
  await screen.findByText("You pay Sam");
  const fills = screen.getAllByRole("button", { name: "Mark as paid" }).map((b) => StyleSheet.flatten(b.props.style).backgroundColor);
  expect(fills).toEqual([light.brand600, light.card]);
});

test("a group with nothing in it says Nothing to settle yet.", async () => {
  const { client } = fakeLedger(
    groupRoutes({ [`GET /groups/${G}/balances`]: () => json(200, { currencies: [] }), [`GET /groups/${G}/settlements`]: () => json(200, []) }),
  );
  await renderApp(routes, client, `/groups/${G}/settle`);
  expect(await screen.findByText("Nothing to settle yet.")).toBeTruthy();
  expect(screen.queryByText("Nobody owes anybody anything.")).toBeNull();
});

test("About ZAR in total is on Settle up, under the payments", async () => {
  const mixed = {
    currencies: [{ currency: "EUR", members: [], transfers: [{ fromMemberId: ME, toMemberId: SAM, amountMinor: 2000 }] }],
    converted: { currency: "ZAR", members: [{ memberId: ME, netMinor: -43397 }, { memberId: SAM, netMinor: 43397 }], transfers: [], excludedCount: 1 },
  };
  const { client } = fakeLedger(groupRoutes({ [`GET /groups/${G}/balances`]: () => json(200, mixed) }));
  await renderApp(routes, client, `/groups/${G}/settle`);
  expect(await screen.findByText("About ZAR in total")).toBeTruthy();
  expect(screen.getByText(/^owes about R\s433,97$/)).toBeTruthy();
  expect(screen.getByText(/Settle up in each currency above\. 1 older expense has no rate yet\.$/)).toBeTruthy();
});

test("paying the same amount to the same person again records a second payment", async () => {
  const { client, calls } = fakeLedger(
    groupRoutes({ [`GET /groups/${G}/balances`]: () => json(200, owing), [`POST /groups/${G}/settlements`]: () => json(201, {}) }),
  );
  await renderApp(routes, client, `/groups/${G}/settle`);
  const loads = () => calls.filter((c) => c.path === `/groups/${G}/balances`).length;
  const posts = () => calls.filter((c) => c.method === "POST");
  for (const n of [1, 2]) {
    await fireEvent.press(await screen.findByText("Mark as paid"));
    await waitFor(() => expect(posts()).toHaveLength(n));
    await waitFor(() => expect(loads()).toBe(n + 1));
    await act(async () => {});
  }
  expect(posts()[0]!.body.id).not.toBe(posts()[1]!.body.id);
  expect(posts()[0]!.headers.get("Idempotency-Key")).not.toBe(posts()[1]!.headers.get("Idempotency-Key"));
});

describe("a suggestion with a version", () => {
  const suggested = (suggestionVersion: string) => ({
    currencies: [{ currency: "ZAR", members: [], transfers: [{ fromMemberId: ME, toMemberId: SAM, amountMinor: 5000, suggestionVersion }] }],
  });
  const CHANGED = /^Nothing was recorded\. The balances changed/;
  const open = async (answer: () => Response, balances: () => object) => {
    const { client, calls } = fakeLedger(
      groupRoutes({ [`GET /groups/${G}/balances`]: () => json(200, balances()), [`POST /groups/${G}/settlements`]: answer }),
    );
    await renderApp(routes, client, `/groups/${G}/settle`);
    await screen.findByText("Mark as paid");
    return {
      posts: () => calls.filter((c) => c.method === "POST"),
      loads: () => calls.filter((c) => c.path === `/groups/${G}/balances`).length,
    };
  };
  const key = (c: { headers: Headers }) => c.headers.get("Idempotency-Key");

  test("marking it as paid sends the version back", async () => {
    const { posts } = await open(() => json(201, {}), () => suggested("v1"));
    await fireEvent.press(screen.getByText("Mark as paid"));
    expect(await screen.findByTestId("paid-stamp")).toBeTruthy();
    expect(posts()[0]!.body).toMatchObject({ amountMinor: 5000, suggestionVersion: "v1" });
    expect(posts()[0]!.body).not.toHaveProperty("manual");
  });

  test("someone else marked it first: it says so, loads the new balances and never stamps", async () => {
    let theyPaid = false;
    const { posts, loads } = await open(
      () => {
        theyPaid = true;
        return json(409, { code: "suggestion_changed" });
      },
      () => (theyPaid ? settled : suggested("v1")),
    );
    await fireEvent.press(screen.getByText("Mark as paid"));

    expect(await screen.findByText(CHANGED)).toBeTruthy();
    expect(await screen.findByText("Nobody owes anybody anything.")).toBeTruthy();
    expect(screen.queryByText("Mark as paid")).toBeNull();
    expect(screen.queryByTestId("paid-stamp")).toBeNull();
    expect(screen.queryByTestId("all-square-landing")).toBeNull();
    expect(screen.queryByText("Something went wrong. Please try again.")).toBeNull();
    expect([posts().length, loads()]).toEqual([1, 2]);
  });

  test("still owed after a refusal: a new card with its own id and key, sent at the new version", async () => {
    let version = "v1";
    const { posts } = await open(
      () => {
        if (version === "v2") return json(201, {});
        version = "v2";
        return json(409, { code: "suggestion_changed" });
      },
      () => suggested(version),
    );
    await fireEvent.press(screen.getByText("Mark as paid"));
    await screen.findByText(CHANGED);
    await fireEvent.press(await screen.findByText("Mark as paid"));

    expect(await screen.findByTestId("paid-stamp")).toBeTruthy();
    expect(screen.queryByText(CHANGED)).toBeNull();
    const [stale, fresh] = posts();
    expect([stale!.body.suggestionVersion, fresh!.body.suggestionVersion]).toEqual(["v1", "v2"]);
    expect(fresh!.body.id).not.toBe(stale!.body.id);
    expect(key(fresh!)).not.toBe(key(stale!));
  });

  test("refused, but the new balances can't be fetched: the old payment can't be pressed again, and Try again brings them", async () => {
    let refused = false;
    let down = true;
    await open(
      () => {
        refused = true;
        return json(409, { code: "suggestion_changed" });
      },
      () => {
        if (refused && down) throw new TypeError("Network request failed");
        return refused ? settled : suggested("v1");
      },
    );
    await fireEvent.press(screen.getByText("Mark as paid"));
    const again = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByText("Mark as paid")).toBeNull();
    expect(screen.getByText(CHANGED)).toBeTruthy();

    down = false;
    await fireEvent.press(again);
    expect(await screen.findByText("Nobody owes anybody anything.")).toBeTruthy();
  });

  test("no answer: trying again sends the very same request", async () => {
    let tries = 0;
    const { posts } = await open(
      () => {
        if (++tries === 1) throw new TypeError("Network request failed");
        return json(201, {});
      },
      () => suggested("v1"),
    );
    await fireEvent.press(screen.getByText("Mark as paid"));
    await screen.findByText("Couldn't reach Kitty. Check your connection and try again.");
    await fireEvent.press(screen.getByText("Mark as paid"));

    expect(await screen.findByTestId("paid-stamp")).toBeTruthy();
    const [first, second] = posts();
    expect(second!.body).toEqual(first!.body);
    expect(key(second!)).toBe(key(first!));
  });

  test("no answer, then newer balances: the id stays with a new key, so a payment that did get through isn't added again", async () => {
    let version = "v1";
    let tries = 0;
    const { posts, loads } = await open(
      () => {
        if (++tries === 1) throw new TypeError("Network request failed");
        return json(409, { code: "already_exists" });
      },
      () => suggested(version),
    );
    await fireEvent.press(screen.getByText("Mark as paid"));
    await screen.findByText("Couldn't reach Kitty. Check your connection and try again.");
    version = "v2";
    await act(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh());
    await waitFor(() => expect(loads()).toBe(2));
    await fireEvent.press(screen.getByText("Mark as paid"));

    expect(await screen.findByText(/^This payment was already recorded/)).toBeTruthy();
    expect(screen.queryByTestId("paid-stamp")).toBeNull();
    const [first, second] = posts();
    expect(second!.body).toEqual({ ...first!.body, suggestionVersion: "v2" });
    expect(key(second!)).not.toBe(key(first!));
  });
});

describe("a debt in another currency", () => {
  const euros = { currencies: [{ currency: "EUR", members: [], transfers: [{ fromMemberId: ME, toMemberId: SAM, amountMinor: 2000 }] }] };
  const ecb = () => json(200, { rate: "19.1987", rateDate: "2026-11-20", source: "ecb" });

  test("settle pays a EUR debt in ZAR at the confirmed rate", async () => {
    const { client, calls } = fakeLedger(
      groupRoutes({
        [`GET /groups/${G}/balances`]: () => json(200, euros),
        [`GET /groups/${G}/fx-rate`]: ecb,
        [`POST /groups/${G}/settlements`]: () => json(201, {}),
      }),
    );
    await renderApp(routes, client, `/groups/${G}/settle`);

    expect(await screen.findByText("1 EUR = 19.1987 ZAR · ECB, 20 Nov 2026")).toBeTruthy();
    await fireEvent.press(screen.getByText("Pay in ZAR instead"));
    await fireEvent.changeText(await screen.findByLabelText(/^Rate/), "19.5");
    expect(await screen.findByText(/^Pay R\s390,00$/)).toBeTruthy();
    await fireEvent.press(screen.getByText("Mark as paid"));

    expect(await screen.findByTestId("paid-stamp")).toBeTruthy();
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.body).toMatchObject({ currency: "EUR", amountMinor: 2000, fxRate: "19.5", paidInGroupCurrency: true });
  });

  test.each([
    ["2028-02-29T21:59:00Z", "2028-02-29"],
    ["2028-02-29T22:00:00Z", "2028-03-01"],
  ])("at %s the rate asked for is the South African day's, %s", async (now, day) => {
    jest.useFakeTimers({ now: new Date(now), advanceTimers: true });
    try {
      const { client, calls } = fakeLedger(groupRoutes({ [`GET /groups/${G}/balances`]: () => json(200, euros), [`GET /groups/${G}/fx-rate`]: ecb }));
      await renderApp(routes, client, `/groups/${G}/settle`);
      await screen.findByText("1 EUR = 19.1987 ZAR · ECB, 20 Nov 2026");
      expect(calls.find((c) => c.path === `/groups/${G}/fx-rate`)!.search).toBe(`?currency=EUR&date=${day}`);
    } finally {
      jest.useRealTimers();
    }
  });

  test("paying in ZAR at the shown rate sends that rate, so the amount stored is the amount shown", async () => {
    const { client, calls } = fakeLedger(
      groupRoutes({
        [`GET /groups/${G}/balances`]: () => json(200, euros),
        [`GET /groups/${G}/fx-rate`]: ecb,
        [`POST /groups/${G}/settlements`]: () => json(201, {}),
      }),
    );
    await renderApp(routes, client, `/groups/${G}/settle`);
    await screen.findByText("1 EUR = 19.1987 ZAR · ECB, 20 Nov 2026");
    await fireEvent.press(screen.getByText("Pay in ZAR instead"));
    expect(await screen.findByText(/^Pay R\s383,97$/)).toBeTruthy();
    await fireEvent.press(screen.getByText("Mark as paid"));

    expect(await screen.findByTestId("paid-stamp")).toBeTruthy();
    expect(calls.find((c) => c.method === "POST")!.body).toMatchObject({ fxRate: "19.1987", paidInGroupCurrency: true });
  });

  test("an invalid typed rate is rejected, not swapped for the ECB rate", async () => {
    const { client, calls } = fakeLedger(
      groupRoutes({
        [`GET /groups/${G}/balances`]: () => json(200, euros),
        [`GET /groups/${G}/fx-rate`]: ecb,
        [`POST /groups/${G}/settlements`]: () => json(400, { code: "fx_rate_invalid" }),
      }),
    );
    await renderApp(routes, client, `/groups/${G}/settle`);
    await screen.findByText("1 EUR = 19.1987 ZAR · ECB, 20 Nov 2026");
    await fireEvent.press(screen.getByText("Pay in ZAR instead"));
    await fireEvent.changeText(await screen.findByLabelText(/^Rate/), "19.");
    await fireEvent.press(screen.getByText("Mark as paid"));

    expect(await screen.findByText("That exchange rate doesn't look right.")).toBeTruthy();
    expect(calls.find((c) => c.method === "POST")!.body.fxRate).toBe("19.");
  });

  test("a rate typed and then hidden again isn't sent", async () => {
    const { client, calls } = fakeLedger(
      groupRoutes({
        [`GET /groups/${G}/balances`]: () => json(200, euros),
        [`GET /groups/${G}/fx-rate`]: ecb,
        [`POST /groups/${G}/settlements`]: () => json(201, {}),
      }),
    );
    await renderApp(routes, client, `/groups/${G}/settle`);
    await screen.findByText("1 EUR = 19.1987 ZAR · ECB, 20 Nov 2026");
    await fireEvent.press(screen.getByText("Pay in ZAR instead"));
    await fireEvent.changeText(await screen.findByLabelText(/^Rate/), "25");
    await fireEvent.press(screen.getByText("Pay in ZAR instead")); // changed their mind: paying in euros
    await fireEvent.press(screen.getByText("Mark as paid"));

    expect(await screen.findByTestId("paid-stamp")).toBeTruthy();
    const body = calls.find((c) => c.method === "POST")!.body;
    expect(body).not.toHaveProperty("fxRate");
    expect(body.paidInGroupCurrency).toBe(false);
  });

  test("settle shows the rate input after fx_rate_required", async () => {
    const { client, calls } = fakeLedger(
      groupRoutes({
        [`GET /groups/${G}/balances`]: () => json(200, euros),
        [`GET /groups/${G}/fx-rate`]: ecb,
        [`POST /groups/${G}/settlements`]: () => json(422, { code: "fx_rate_required" }),
      }),
    );
    await renderApp(routes, client, `/groups/${G}/settle`);
    await screen.findByText("1 EUR = 19.1987 ZAR · ECB, 20 Nov 2026");
    expect(screen.queryByLabelText(/^Rate/)).toBeNull();

    await fireEvent.press(screen.getByText("Mark as paid"));

    expect(await screen.findByText("We couldn't look up the exchange rate. Enter it to record this payment.")).toBeTruthy();
    expect(screen.getByLabelText(/^Rate/)).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });
});

describe("what a payment covers", () => {
  const PIZZA = "44444444-4444-4444-8444-444444444444";
  const UBER = "55555555-5555-4555-8555-555555555555";
  const money = (minor: number) => ({ currency: "ZAR", minor, text: "" });
  const line = (expenseId: string, description: string, date: string, open: number) => ({
    item: { expenseId, description, date, category: "food", total: money(open * 2), myShare: money(open), paidBy: "Sam" },
    open: money(open),
  });
  const open = {
    fromMemberId: ME,
    toMemberId: SAM,
    currencies: [
      {
        currency: "ZAR",
        fromOwes: [line(PIZZA, "Pizza", "2026-11-01", 4000), line(UBER, "Uber", "2026-11-10", 2500)],
        fromOwesTotal: money(6500),
        toOwes: [],
        toOwesTotal: money(0),
      },
    ],
  };

  test("ticked items go with Mark as paid", async () => {
    const { client, calls } = fakeLedger(
      groupRoutes({
        [`GET /groups/${G}/balances`]: () => json(200, owing),
        [`GET /groups/${G}/open-items`]: () => json(200, open),
        [`POST /groups/${G}/settlements`]: () => json(201, {}),
      }),
    );
    await renderApp(routes, client, `/groups/${G}/settle`);
    await fireEvent.press(await screen.findByText("What it covers"));
    await fireEvent.press(screen.getByRole("checkbox", { name: /^Uber · 10 Nov · R\s25,00 open$/ }));
    await fireEvent.press(screen.getByText("Mark as paid"));

    expect(await screen.findByTestId("paid-stamp")).toBeTruthy();
    expect(calls.find((c) => c.method === "GET" && c.path === `/groups/${G}/open-items`)!.search).toBe(`?from=${ME}&to=${SAM}`);
    expect(calls.find((c) => c.method === "POST")!.body).toMatchObject({ amountMinor: 5000, covers: [{ expenseId: UBER, amountMinor: 2500 }] });
  });

  test("a partly covered item says so", async () => {
    const { client } = fakeLedger(
      groupRoutes({ [`GET /groups/${G}/balances`]: () => json(200, owing), [`GET /groups/${G}/open-items`]: () => json(200, open) }),
    );
    await renderApp(routes, client, `/groups/${G}/settle`);
    await fireEvent.press(await screen.findByText("What it covers"));
    await fireEvent.press(screen.getByRole("checkbox", { name: /^Uber/ }));
    await fireEvent.press(screen.getByRole("checkbox", { name: /^Pizza/ }));

    expect(await screen.findByText(/^Uber: R\s10,00 of R\s25,00$/)).toBeTruthy();
  });

  test("a ticked item the payment doesn't reach says so", async () => {
    const withGroceries = {
      ...open,
      currencies: [{ ...open.currencies[0]!, fromOwes: [...open.currencies[0]!.fromOwes, line("e-groceries", "Groceries", "2026-11-20", 3000)] }],
    };
    const { client } = fakeLedger(
      groupRoutes({ [`GET /groups/${G}/balances`]: () => json(200, owing), [`GET /groups/${G}/open-items`]: () => json(200, withGroceries) }),
    );
    await renderApp(routes, client, `/groups/${G}/settle`);
    await fireEvent.press(await screen.findByText("What it covers"));
    for (const name of [/^Groceries/, /^Uber/, /^Pizza/]) await fireEvent.press(screen.getByRole("checkbox", { name }));

    expect(await screen.findByText(/^Uber: R\s10,00 of R\s25,00$/)).toBeTruthy();
    expect(screen.getByText("Groceries: not covered, the payment runs out")).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: /^Groceries/ }).props.accessibilityState).toMatchObject({ checked: true });
  });

  test("another card keeps its ticks and typed rate when one is paid", async () => {
    const euro = { currency: "EUR", members: [], transfers: [{ fromMemberId: SAM, toMemberId: ME, amountMinor: 2000 }] };
    let paid = false;
    const { client } = fakeLedger(
      groupRoutes({
        [`GET /groups/${G}/balances`]: () => json(200, { currencies: paid ? [euro] : [...owing.currencies, euro] }),
        [`GET /groups/${G}/fx-rate`]: () => json(200, { rate: "19.1987", rateDate: "2026-11-20", source: "ecb" }),
        [`GET /groups/${G}/open-items`]: () => json(200, { ...open, currencies: [{ ...open.currencies[0]!, currency: "EUR" }] }),
        [`POST /groups/${G}/settlements`]: () => {
          paid = true;
          return json(201, {});
        },
      }),
    );
    await renderApp(routes, client, `/groups/${G}/settle`);
    await fireEvent.press(await screen.findByText("What it covers"));
    await fireEvent.press(screen.getByRole("checkbox", { name: /^Uber/ }));
    await fireEvent.press(screen.getByText("Pay in ZAR instead"));
    await fireEvent.changeText(await screen.findByLabelText(/^Rate/), "19.5");

    await fireEvent.press(screen.getAllByText("Mark as paid")[0]!);

    await waitFor(() => expect(screen.queryByText("You pay Sam")).toBeNull(), { timeout: 4000 });
    expect(screen.getByRole("checkbox", { name: /^Uber/ }).props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.getByLabelText(/^Rate/).props.value).toBe("19.5");
  });

  test("after deleting a payment the open items are fetched again, and ticks on items that are gone are dropped", async () => {
    const alert = jest.spyOn(Alert, "alert");
    let deleted = false;
    const zar = open.currencies[0]!;
    const { client, calls } = fakeLedger(
      groupRoutes({
        [`GET /groups/${G}/balances`]: () => json(200, owing),
        [`GET /groups/${G}/settlements`]: () => json(200, deleted ? [] : [payment]),
        [`GET /groups/${G}/open-items`]: () =>
          json(200, deleted ? { ...open, currencies: [{ ...zar, fromOwes: [zar.fromOwes[0]!, line("e-taxi", "Taxi", "2026-11-12", 500)] }] } : open),
        [`DELETE /groups/${G}/settlements/${payment.payment.id}`]: () => {
          deleted = true;
          return json(204);
        },
        [`POST /groups/${G}/settlements`]: () => json(201, {}),
      }),
    );
    await renderApp(routes, client, `/groups/${G}/settle`);
    await fireEvent.press(await screen.findByText("What it covers"));
    for (const name of [/^Pizza/, /^Uber/]) await fireEvent.press(screen.getByRole("checkbox", { name }));
    await fireEvent.press(screen.getByRole("button", { name: /^You paid Sam/ }));
    await fireEvent.press(screen.getByText("Delete"));
    await act(async () => alert.mock.calls[0]![2]!.find((b) => b.text === "Delete")!.onPress!());
    alert.mockRestore();

    expect(await screen.findByRole("checkbox", { name: /^Taxi/ })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /^Uber/ })).toBeNull();
    await fireEvent.press(screen.getByText("Mark as paid"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    expect(calls.find((c) => c.method === "POST")!.body.covers).toEqual([{ expenseId: PIZZA, amountMinor: 4000 }]);
  });

  test("open items that can't be loaded leave the transfer without ticks", async () => {
    const { client } = fakeLedger(
      groupRoutes({
        [`GET /groups/${G}/balances`]: () => json(200, owing),
        [`GET /groups/${G}/open-items`]: () => {
          throw new TypeError("Network request failed");
        },
      }),
    );
    await renderApp(routes, client, `/groups/${G}/settle`);
    expect(await screen.findByText("Mark as paid")).toBeTruthy();
    expect(screen.queryByText("What it covers")).toBeNull();
  });
});

describe("Paid", () => {
  test("recent payments list and delete", async () => {
    const alert = jest.spyOn(Alert, "alert");
    let deleted = false;
    const { client, calls } = fakeLedger(
      groupRoutes({
        [`GET /groups/${G}/balances`]: () => json(200, settled),
        [`GET /groups/${G}/settlements`]: () => json(200, deleted ? [] : [payment]),
        [`DELETE /groups/${G}/settlements/${P}`]: () => {
          deleted = true;
          return json(204);
        },
      }),
    );
    await renderApp(routes, client, `/groups/${G}/settle`);

    expect(await screen.findByText("Paid")).toBeTruthy();
    expect(screen.getByText("Nobody owes anybody anything.")).toBeTruthy();
    expect(calls.find((c) => c.path === `/groups/${G}/settlements`)!.search).toBe("?limit=20");
    await fireEvent.press(screen.getByRole("button", { name: /^You paid Sam R\s25,00, 20 Nov$/ }));
    await fireEvent.press(screen.getByRole("button", { name: /^Delete payment: You paid Sam R\s25,00$/ }));
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(0); // nothing until confirmed

    const [title, message, buttons] = alert.mock.calls[0]!;
    expect([title, message]).toEqual(["Delete this payment?", "Its items go back on the list."]);
    expect(buttons!.map((b) => b.text)).toEqual(["Cancel", "Delete"]);
    await act(async () => buttons!.find((b) => b.text === "Delete")!.onPress!());

    expect(await screen.findByText("Payment deleted.")).toBeTruthy();
    const del = calls.find((c) => c.method === "DELETE")!;
    expect(del.path).toBe(`/groups/${G}/settlements/${P}`);
    expect(del.headers.get("Idempotency-Key")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Paid")).toBeNull());
    expect(calls.filter((c) => c.path === `/groups/${G}/balances`)).toHaveLength(2);
    alert.mockRestore();
  });

  test("a paid row opens to what it was for and Delete", async () => {
    const { client } = fakeLedger(
      groupRoutes({ [`GET /groups/${G}/balances`]: () => json(200, settled), [`GET /groups/${G}/settlements`]: () => json(200, [payment]) }),
    );
    await renderApp(routes, client, `/groups/${G}/settle`);
    const row = await screen.findByRole("button", { name: /^You paid Sam R\s25,00, 20 Nov$/ });
    expect(screen.getByText("You paid Sam")).toBeTruthy();
    expect(screen.getByText("20 Nov")).toBeTruthy();
    expect(screen.getByText(/^R\s25,00$/)).toBeTruthy();
    expect(screen.queryByText("for: Uber")).toBeNull();
    expect(screen.queryByText("Delete")).toBeNull();

    await fireEvent.press(row);
    expect(screen.getByText("for: Uber")).toBeTruthy();
    expect(screen.getByText("Delete")).toBeTruthy();

    await fireEvent.press(row);
    expect(screen.queryByText("Delete")).toBeNull();
  });

  test("only the payer’s file actions appear, without posting another payment", async () => {
    const { client, calls } = fakeLedger(groupRoutes({
      [`GET /groups/${G}/balances`]: () => json(200, settled),
      [`GET /groups/${G}/settlements`]: () => json(200, [payment]),
      [`GET /groups/${G}/documents/payment/${P}`]: () => json(200, {
        canUpload: true, canRespond: false, recipientId: SAM, status: "pending", documents: [], version: 0, responseVersion: 0,
      }),
    }));
    await renderApp(routes, client, `/groups/${G}/settle`);
    await fireEvent.press(await screen.findByRole("button", { name: /^You paid Sam/ }));
    await fireEvent.press(await screen.findByText("Proof and acknowledgement"));
    expect(await screen.findByText("Attach proof")).toBeTruthy();
    expect(screen.queryByText("I received it")).toBeNull();
    expect(calls.filter(c => c.method !== "GET")).toHaveLength(0);
  });

  test("payments that can't be loaded leave the section out", async () => {
    const { client } = fakeLedger(
      groupRoutes({ [`GET /groups/${G}/balances`]: () => json(200, owing), [`GET /groups/${G}/settlements`]: () => json(500, { code: "unexpected" }) }),
    );
    await renderApp(routes, client, `/groups/${G}/settle`);
    expect(await screen.findByText("You pay Sam")).toBeTruthy();
    expect(screen.queryByText("Paid")).toBeNull();
  });
});
