import { fireEvent, screen, waitFor } from "expo-router/testing-library";
import { Text } from "react-native";
import Account from "../src/app/(app)/(tabs)/account";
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
