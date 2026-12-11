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

test("screen headers outside the tabs use Kitty's font", async () => {
  await renderApp(routes, fakeLedger({}).client, "/join");
  await screen.findByLabelText("Invite link");
  // A native header: its title and font are props of the header element, not text on screen.
  const header = findHost(screen.root, (n) => n.props?.title === "Join a group" && "titleFontFamily" in n.props);
  expect(header?.props?.titleFontFamily).toBe("PlusJakartaSans-Bold");
  expect(["normal", "400", undefined]).toContain(header?.props?.titleFontWeight); // a weight on top of a custom font falls back to the system font
});

type Host = { props?: Record<string, unknown>; children?: (Host | string)[] };
function findHost(node: Host | null | undefined, match: (n: Host) => boolean): Host | undefined {
  if (!node) return undefined;
  if (match(node)) return node;
  for (const child of node.children ?? []) {
    const found = typeof child === "string" ? undefined : findHost(child, match);
    if (found) return found;
  }
  return undefined;
}
