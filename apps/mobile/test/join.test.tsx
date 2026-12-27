import { errorMessage } from "@kitty/core";
import * as Clipboard from "expo-clipboard";
import { fireEvent, screen, waitFor, within } from "expo-router/testing-library";
import { Text } from "react-native";
import { Stack } from "expo-router";
import Invite from "../src/app/(app)/invite/[token]";
import Join from "../src/app/(app)/join";
import { fakeLedger, json } from "./support/fake-ledger";
import { renderApp } from "./support/render-app";

jest.mock("expo-clipboard", () => ({ getStringAsync: jest.fn(), setStringAsync: jest.fn() }));

const routes = { "(app)/join": Join, "(app)/invite/[token]": () => <Text>Invite page</Text> };

const paste = () => fireEvent.press(screen.getByRole("button", { name: "Paste the link" }));
const copied = jest.mocked(Clipboard.getStringAsync);
beforeEach(() => copied.mockReset().mockResolvedValue(""));

test("Paste the link opens the invite", async () => {
  copied.mockResolvedValue("Join me on Kitty: kitty://invite/tok1");
  const { app } = await renderApp(routes, fakeLedger({}).client, "/join");
  await screen.findByText("Got an invite link?");
  expect(copied).not.toHaveBeenCalled(); // only when it's asked for
  await paste();
  expect(await screen.findByText("Invite page")).toBeTruthy();
  expect(app.getPathname()).toBe("/invite/tok1");
});

test.each([["the wrong thing copied", async () => "my bank details"], ["nothing copied", async () => ""], ["a clipboard that can't be read", async () => Promise.reject(new Error("no"))]])(
  "%s opens an empty box to type in", async (_, read) => {
    copied.mockImplementation(read);
    await renderApp(routes, fakeLedger({}).client, "/join");
    await screen.findByText("Got an invite link?");
    expect(screen.queryByLabelText("Invite link")).toBeNull();
    await paste();
    expect(await screen.findByText("That doesn't look like a Kitty invite link.")).toBeTruthy();
    expect(screen.getByLabelText("Invite link").props.value).toBe("");
  });

const typeIn = async (text: string) => {
  await fireEvent.press(await screen.findByRole("button", { name: "Type it in instead" }));
  await fireEvent.changeText(screen.getByLabelText("Invite link"), text);
  await fireEvent.press(screen.getByRole("button", { name: "Join" }));
};

test("a typed invite link opens the invite", async () => {
  const { app } = await renderApp(routes, fakeLedger({}).client, "/join");
  await typeIn("kitty://invite/tok1");
  expect(await screen.findByText("Invite page")).toBeTruthy();
  await waitFor(() => expect(app.getPathname()).toBe("/invite/tok1"));
});

test("anything else says it isn't an invite link", async () => {
  await renderApp(routes, fakeLedger({}).client, "/join");
  await typeIn("hello");
  expect(await screen.findByText("That doesn't look like a Kitty invite link.")).toBeTruthy();
});

describe("an invite", () => {
  const invited = { ...routes, "(app)/invite/[token]": Invite, "(app)/groups/[id]/index": () => <Text>Group home</Text> };
  const open = (reply: () => Response, extra = {}) => renderApp(invited, fakeLedger({ "GET /invites/tok1": reply, ...extra }).client, "/invite/tok1");

  test("has the group's name on its letter, and the spot you'd take over under it", async () => {
    await open(() => json(200, { groupName: "Cape Town trip", placeholderName: "Zakes" }));
    const letter = within(await screen.findByTestId("letter"));
    expect(letter.getByText("You're invited to")).toBeTruthy();
    expect(letter.getByText("Cape Town trip").props.numberOfLines).toBe(2);
    expect(screen.getByText("You'll take over the spot named Zakes, with everything already recorded for them.")).toBeTruthy();
  });

  test("joins from the button at the bottom", async () => {
    const { app } = await open(() => json(200, { groupName: "Cape Town trip", placeholderName: null }), { "POST /invites/tok1/accept": () => json(200, { id: "g1" }) });
    await screen.findByTestId("letter");
    expect(screen.queryByText(/take over the spot/)).toBeNull();
    await fireEvent.press(within(screen.getByTestId("band-footer")).getByRole("button", { name: "Join group" }));
    await waitFor(() => expect(app.getPathname()).toBe("/groups/g1"));
  });

  test("that has expired is a closed envelope and why, with nothing to press", async () => {
    await open(() => json(404, { code: "not_found" }));
    expect(await screen.findByText(errorMessage("not_found")!)).toBeTruthy();
    expect(screen.getByTestId("envelope", { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByTestId("letter")).toBeNull();
    expect(screen.queryByRole("button", { name: "Join group" })).toBeNull();
  });
});

test("screen headers outside the tabs use Kitty's font", async () => {
  const Detail = () => <><Stack.Screen options={{ title: "Details" }} /><Text>Detail body</Text></>;
  await renderApp({ "(app)/detail": Detail }, fakeLedger({}).client, "/detail");
  await screen.findByText("Detail body");
  // A native header: its title and font are props of the header element, not text on screen.
  const header = findHost(screen.root, (n) => n.props?.title === "Details" && "titleFontFamily" in n.props);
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
