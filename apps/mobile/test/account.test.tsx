import { fireEvent, screen, waitFor } from "expo-router/testing-library";
import { Text } from "react-native";
import { formatMoney as fmt } from "@kitty/money";
import Account from "../src/app/(app)/(tabs)/account";
import Limit from "../src/app/(app)/limit";
import { loadCountBills, loadLimit, saveLimit } from "../src/home/limit";
import { fakeLedger, json } from "./support/fake-ledger";
import { renderApp } from "./support/render-app";

const routes = { "(app)/(tabs)/account": Account, "(app)/notifications": () => <Text>Notifications page</Text> };

test("shows who is signed in", async () => {
  const { client } = fakeLedger({ "GET /me": () => json(200, { id: "user-me", displayName: "Zee", email: "zee@example.com" }) });
  await renderApp(routes, client, "/account");
  expect(await screen.findByText("Zee")).toBeTruthy();
  expect(screen.getByText("zee@example.com")).toBeTruthy();
});

test("opens notification settings", async () => {
  const { client } = fakeLedger({ "GET /me": () => json(200, { id: "user-me", displayName: "Zee", email: null }) });
  const { app } = await renderApp(routes, client, "/account");
  await fireEvent.press(await screen.findByRole("link", { name: "Notification settings" }));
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
    expect((await row()).props.accessibilityLabel).toBe("Owing limit, Off");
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
    const toggle = await screen.findByLabelText("Count bills toward my limit");
    expect(toggle.props.value).toBe(true);
    await fireEvent(toggle, "valueChange", false);
    await waitFor(async () => expect(await loadCountBills("test-user")).toBe(false));
  });
});

