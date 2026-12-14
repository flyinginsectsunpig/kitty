import AsyncStorage from "@react-native-async-storage/async-storage";
import { fireEvent, screen, waitFor } from "expo-router/testing-library";
import { Text } from "react-native";
import { formatMoney as fmt } from "@kitty/money";
import Account from "../src/app/(app)/(tabs)/account";
import Limit from "../src/app/(app)/limit";
import { loadCountBills, loadLimit, saveLimit } from "../src/home/limit";
import { fakeLedger, json } from "./support/fake-ledger";
import { renderApp } from "./support/render-app";

const routes = { "(app)/(tabs)/account": Account, "(app)/notifications": () => <Text>Notifications page</Text>, "(app)/pay": () => <Text>Pay page</Text> };

test("shows who is signed in", async () => {
  const { client } = fakeLedger({ "GET /me": () => json(200, { id: "user-me", displayName: "Zee", email: "zee@example.com" }) });
  await renderApp(routes, client, "/account");
  expect(await screen.findByText("Zee")).toBeTruthy();
  expect(screen.getByText("zee@example.com")).toBeTruthy();
});

test("opens notification settings", async () => {
  const { client } = fakeLedger({ "GET /me": () => json(200, { id: "user-me", displayName: "Zee", email: null }) });
  const { app } = await renderApp(routes, client, "/account");
  await fireEvent.press(await screen.findByRole("link", { name: /^Notifications/ }));
  expect(await screen.findByText("Notifications page")).toBeTruthy();
  expect(app.getPathname()).toBe("/notifications");
});

test("signing out works even when your details couldn't load", async () => {
  const { client } = fakeLedger({
    "GET /me": () => {
      throw new TypeError("Network request failed");
    },
  });
  const { store } = await renderApp(routes, client, "/account");
  await fireEvent.press(await screen.findByText("Sign out"));
  await waitFor(() => expect(store.data.has("kitty.tokens")).toBe(false));
});

describe("your settings at a glance", () => {
  const ME = { id: "user-me", displayName: "Zee", email: "zee@example.com" };
  const news = { expensePush: true, expenseEmail: false, paymentPush: true, paymentEmail: false, weeklyPush: true, weeklyEmail: false, reminderPush: true, reminderEmail: false, emailAvailable: true };
  const personal = (pay: unknown) => ({ pay, period: { start: "2026-12-01", end: "2026-12-31" }, bills: [], later: [] });
  const label = (name: RegExp) => screen.getByRole("link", { name }).props.accessibilityLabel;

  test("each row says how it's set", async () => {
    const { client } = fakeLedger({
      "GET /me": () => json(200, ME),
      "GET /groups": () => json(200, []),
      "GET /me/notifications": () => json(200, news),
      "GET /me/personal": () => json(200, personal({ payMinor: 2400000, currency: "ZAR", payday: 25 })),
    });
    const { app } = await renderApp(routes, client, "/account");
    await waitFor(() => expect(label(/^Notifications/)).toBe("Notifications, Phone only"));
    await waitFor(() => expect(label(/^Owing limit/)).toBe("Owing limit, Off"));
    await waitFor(() => expect(label(/^Your pay/)).toBe("Your pay, On the 25th"));
    await fireEvent.press(screen.getByRole("link", { name: /^Your pay/ }));
    expect(app.getPathname()).toBe("/pay");
  });

  test("no pay yet says so", async () => {
    const { client } = fakeLedger({ "GET /me": () => json(200, ME), "GET /me/personal": () => json(200, personal(null)) });
    await renderApp(routes, client, "/account");
    await waitFor(() => expect(label(/^Your pay/)).toBe("Your pay, Not set"));
  });

  test("a value that couldn't load is blank, not Off or Not set", async () => {
    const down = () => {
      throw new TypeError("Network request failed");
    };
    const { client } = fakeLedger({ "GET /me": () => json(200, ME), "GET /groups": down, "GET /me/notifications": down, "GET /me/personal": down });
    await renderApp(routes, client, "/account");
    await screen.findByText("Zee");
    expect(label(/^Notifications/)).toBe("Notifications");
    expect(label(/^Your pay/)).toBe("Your pay");
    expect(screen.queryByText("Not set")).toBeNull();
  });

  test("the limit is blank until it's been read from the phone", async () => {
    const read = jest.mocked(AsyncStorage.getItem);
    const real = read.getMockImplementation()!;
    read.mockImplementation(() => new Promise(() => {}));
    const { client } = fakeLedger({ "GET /me": () => json(200, ME) });
    await renderApp(routes, client, "/account");
    expect((await screen.findByRole("link", { name: /^Owing limit/ })).props.accessibilityLabel).toBe("Owing limit");
    read.mockImplementation(real);
  });
});

describe("owing limit", () => {
  const limitRoutes = { ...routes, "(app)/limit": Limit };
  const ledger = () =>
    fakeLedger({
      "GET /me": () => json(200, { id: "user-me", displayName: "Zee", email: null }),
      "GET /groups": () => json(200, [{ id: "g1", name: "Flat", baseCurrency: "ZAR", memberCount: 2, myNet: [] }]),
    }).client;
  const row = () => screen.findByRole("link", { name: /^Owing limit/ });

  test("is off until set", async () => {
    await renderApp(limitRoutes, ledger(), "/account");
    await waitFor(async () => expect((await row()).props.accessibilityLabel).toBe("Owing limit, Off"));
  });

  test("setting R1,000 shows it on the Me tab", async () => {
    await renderApp(limitRoutes, ledger(), "/account");
    await fireEvent.press(await row());
    await fireEvent.changeText(await screen.findByLabelText("Most you want to owe (ZAR)"), "1000");
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    await waitFor(async () => expect((await row()).props.accessibilityLabel).toBe(`Owing limit, ${fmt(100000, "ZAR")}`));
    expect(await loadLimit("test-user")).toEqual({ currency: "ZAR", minor: 100000 });
  });

  test("turning it off clears it", async () => {
    await renderApp(limitRoutes, ledger(), "/limit");
    await fireEvent.changeText(await screen.findByLabelText("Most you want to owe (ZAR)"), "500");
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    await waitFor(async () => expect(await loadLimit("test-user")).not.toBeNull());
    await fireEvent.press(await row());
    await fireEvent.press(await screen.findByRole("button", { name: "Turn off" }));
    await waitFor(async () => expect((await row()).props.accessibilityLabel).toBe("Owing limit, Off"));
    expect(await loadLimit("test-user")).toBeNull();
  });

  test("zero or nonsense isn't saved", async () => {
    await renderApp(limitRoutes, ledger(), "/limit");
    await fireEvent.changeText(await screen.findByLabelText("Most you want to owe (ZAR)"), "0");
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Enter an amount above zero.")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Most you want to owe (ZAR)"), "abc");
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Enter an amount above zero.")).toBeTruthy();
    expect(await loadLimit("test-user")).toBeNull();
  });

  const owing = (netMinor: number, unpaid = 0) =>
    fakeLedger({
      "GET /groups": () => json(200, [{ id: "g1", name: "Flat", baseCurrency: "ZAR", memberCount: 2, myNet: [{ currency: "ZAR", netMinor: -netMinor }] }]),
      "GET /me/personal": () =>
        json(200, {
          pay: null,
          period: { start: "2026-12-01", end: "2026-12-31" },
          later: [],
          bills: unpaid ? [{ id: "b1", name: "Rent", expectedMinor: unpaid, currency: "ZAR", varies: false, repeat: "monthly", dayOfMonth: 1, onDate: null, dueOn: "2026-12-01", paid: false, actualMinor: null, paidDueOn: null, removed: false }] : [],
        }),
    }).client;
  const ring = () => screen.queryByTestId("coin-ring", { includeHiddenElements: true });

  test("the coin shows Home's figure, and follows − and + before anything is saved", async () => {
    await saveLimit("test-user", { currency: "ZAR", minor: 100000 });
    await renderApp(limitRoutes, owing(50000), "/limit");
    expect(await screen.findByText(fmt(50000, "ZAR"))).toBeTruthy();
    expect(await screen.findByText("50% of your limit")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Lower" }));
    expect(screen.getByLabelText("Most you want to owe (ZAR)").props.value).toBe(fmt(90000, "ZAR"));
    expect(screen.getByText("55% of your limit")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Higher" }));
    expect(screen.getByText("54% of your limit")).toBeTruthy(); // R 910,00: smaller steps under R 1 000
    expect(await loadLimit("test-user")).toEqual({ currency: "ZAR", minor: 100000 });
  });

  test("bills count, until they're switched off", async () => {
    await saveLimit("test-user", { currency: "ZAR", minor: 100000 });
    await renderApp(limitRoutes, owing(50000, 60000), "/limit");
    expect(await screen.findByText(fmt(110000, "ZAR"))).toBeTruthy();
    expect(await screen.findByText(`${fmt(10000, "ZAR")} over your limit`)).toBeTruthy();
    await fireEvent(screen.getByLabelText("Count bills too"), "valueChange", false);
    expect(await screen.findByText("50% of your limit")).toBeTruthy();
    expect(screen.getByText(fmt(110000, "ZAR"))).toBeTruthy(); // what you owe is the same either way
  });

  test("a first limit: an empty box to type in, an empty ring, and no − or + yet", async () => {
    await renderApp(limitRoutes, owing(50000), "/limit");
    const box = await screen.findByLabelText("Most you want to owe (ZAR)");
    expect(box.props).toMatchObject({ value: "", autoFocus: true });
    expect(await screen.findByText(fmt(50000, "ZAR"))).toBeTruthy();
    expect(ring()).toBeNull();
    expect(screen.queryByText(/of your limit/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Higher" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull(); // nothing to turn off
    await fireEvent.changeText(box, "1000");
    expect(screen.getByRole("button", { name: "Higher" })).toBeTruthy();
    expect(screen.getByText("50% of your limit")).toBeTruthy();
    expect(ring()).toBeTruthy();
  });

  test("bills that can't load: no figure without them, and a way to try again", async () => {
    await saveLimit("test-user", { currency: "ZAR", minor: 100000 });
    let down = true;
    const { client } = fakeLedger({
      "GET /groups": () => json(200, [{ id: "g1", name: "Flat", baseCurrency: "ZAR", memberCount: 2, myNet: [{ currency: "ZAR", netMinor: -50000 }] }]),
      "GET /me/personal": () => (down ? json(500, { code: "unexpected" }) : json(200, { pay: null, period: { start: "2026-12-01", end: "2026-12-31" }, later: [], bills: [] })),
    });
    await renderApp(limitRoutes, client, "/limit");
    expect(await screen.findByText("Your bills couldn't load.")).toBeTruthy();
    expect(screen.queryByText(fmt(50000, "ZAR"))).toBeNull();
    expect(screen.queryByText(/of your limit/)).toBeNull();
    expect(ring()).toBeNull();
    down = false;
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("50% of your limit")).toBeTruthy();
    expect(screen.queryByText("Your bills couldn't load.")).toBeNull();
  });

  test("tapping the amount turns it into one to type in", async () => {
    await saveLimit("test-user", { currency: "ZAR", minor: 150000 });
    await renderApp(limitRoutes, owing(50000), "/limit");
    const box = () => screen.getByLabelText("Most you want to owe (ZAR)");
    await waitFor(() => expect(box().props.value).toBe(fmt(150000, "ZAR")));
    await fireEvent(box(), "focus");
    expect(box().props.value).toBe("1500,00");
    await fireEvent(box(), "blur");
    expect(box().props.value).toBe(fmt(150000, "ZAR"));
  });

  /** A ledger whose groups answer only when `release()` is called: a slow connection. */
  function slowLedger() {
    let release = () => {};
    const ready = new Promise<void>((r) => (release = r));
    const client = fakeLedger({
      "GET /me": () => json(200, { id: "user-me", displayName: "Zee", email: null }),
      "GET /groups": async () => {
        await ready;
        return json(200, [{ id: "g1", name: "Trip", baseCurrency: "EUR", memberCount: 2, myNet: [] }]);
      },
    }).client;
    return { client, release: () => release() };
  }

  test("the limit can't be saved until the main currency is known", async () => {
    const { client, release } = slowLedger();
    await renderApp(limitRoutes, client, "/limit");
    const save = await screen.findByRole("button", { name: "Save" });
    expect(save.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    expect(screen.queryByLabelText(/\(ZAR\)/)).toBeNull();
    release();
    expect(await screen.findByLabelText("Most you want to owe (EUR)")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" }).props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
  });

  test("while groups load, the Me row shows the saved limit, not Off", async () => {
    await saveLimit("test-user", { currency: "EUR", minor: 50000 });
    const { client } = slowLedger();
    await renderApp(limitRoutes, client, "/account");
    await waitFor(async () => expect((await row()).props.accessibilityLabel).toBe(`Owing limit, ${fmt(50000, "EUR")}`));
  });

  test("the limit screen can stop counting bills toward the limit", async () => {
    await renderApp(limitRoutes, ledger(), "/limit");
    const toggle = await screen.findByLabelText("Count bills too");
    expect(toggle.props.value).toBe(true);
    await fireEvent(toggle, "valueChange", false);
    await waitFor(async () => expect(await loadCountBills("test-user")).toBe(false));
  });
});

