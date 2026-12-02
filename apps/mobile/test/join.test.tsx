import { fireEvent, screen, waitFor } from "expo-router/testing-library";
import { Text } from "react-native";
import Join from "../src/app/(app)/join";
import { fakeLedger } from "./support/fake-ledger";
import { renderApp } from "./support/render-app";

const routes = { "(app)/join": Join, "(app)/invite/[token]": () => <Text>Invite page</Text> };

test("a pasted invite link opens the invite", async () => {
  const { app } = await renderApp(routes, fakeLedger({}).client, "/join");
  await fireEvent.changeText(await screen.findByLabelText("Invite link"), "kitty://invite/tok1");
  await fireEvent.press(screen.getByRole("button", { name: "Join" }));
  expect(await screen.findByText("Invite page")).toBeTruthy();
  await waitFor(() => expect(app.getPathname()).toBe("/invite/tok1"));
});

test("anything else says it isn't an invite link", async () => {
  await renderApp(routes, fakeLedger({}).client, "/join");
  await fireEvent.changeText(await screen.findByLabelText("Invite link"), "hello");
  await fireEvent.press(screen.getByRole("button", { name: "Join" }));
  expect(await screen.findByText("That doesn't look like a Kitty invite link.")).toBeTruthy();
});
