import { coinTotals } from "@kitty/core";
import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import { Text } from "react-native";
import { useGroupBalances } from "../src/home/useGroupBalances";
import { fakeLedger, json, type Call, type Handler } from "./support/fake-ledger";
import { renderApp } from "./support/render-app";

/** What the hook said on one render. */
type Seen = { ready: boolean; main: string; count: number | null };

/** A screen showing only what useGroupBalances() says, with a way to reload it; every render is kept in `seen`. */
function probe() {
  const seen: Seen[] = [];
  function Probe() {
    const { groups, main, ready } = useGroupBalances();
    seen.push({ ready, main, count: groups.data?.length ?? null });
    return (
      <>
        <Text>{ready ? `Main ${main}` : "Not ready"}</Text>
        <Text>{groups.offlineSince === null ? "Online" : "Offline copy"}</Text>
        <Text onPress={() => void groups.reload()}>Reload</Text>
      </>
    );
  }
  return { seen, routes: { "(app)/probe": Probe } };
}

const group = (id: string, baseCurrency: string, owe = 0) => ({ id, name: id, baseCurrency, memberCount: 2, myNet: owe ? [{ currency: baseCurrency, netMinor: -owe }] : [] });
const down = () => {
  throw new TypeError("Network request failed");
};
const asked = (calls: Call[]) => calls.filter((c) => c.method === "GET" && c.path === "/groups").length;

test("not ready while my groups are on their way; then the main currency is theirs, not a guess", async () => {
  let open = () => {};
  const opened = new Promise<void>((r) => (open = r));
  const { client, calls } = fakeLedger({
    "GET /groups": async () => {
      await opened;
      return json(200, [group("trip", "EUR", 2000), group("ski", "EUR")]);
    },
  });
  const { seen, routes } = probe();
  await renderApp(routes, client, "/probe");
  expect(await screen.findByText("Not ready")).toBeTruthy();
  await waitFor(() => expect(asked(calls)).toBeGreaterThan(0));
  expect(seen.some((s) => s.ready)).toBe(false); // nothing to save a limit in yet
  open();
  expect(await screen.findByText("Main EUR")).toBeTruthy();
  expect(seen.filter((s) => s.ready).every((s) => s.main === "EUR" && s.count === 2)).toBe(true);
  expect(seen.filter((s) => !s.ready).every((s) => s.count === null)).toBe(true);
  expect(calls.every((c) => c.method === "GET" && c.path === "/groups")).toBe(true); // friends only: nothing personal
});

test.each<[string, Handler]>([
  ["no connection and no copy yet", down],
  ["a server error", () => json(500, { code: "internal" })],
])("%s: never ready", async (_, answer) => {
  const { client, calls } = fakeLedger({ "GET /groups": answer });
  const { seen, routes } = probe();
  await renderApp(routes, client, "/probe");
  await waitFor(() => expect(asked(calls)).toBeGreaterThan(0));
  await act(async () => {}); // the failure has landed
  expect(screen.getByText("Not ready")).toBeTruthy();
  expect(seen.some((s) => s.ready)).toBe(false);
});

test("no groups yet is ready, with coinTotals' main for none", async () => {
  const { client } = fakeLedger({ "GET /groups": () => json(200, []) });
  const { seen, routes } = probe();
  await renderApp(routes, client, "/probe");
  expect(await screen.findByText(`Main ${coinTotals([]).main}`)).toBeTruthy();
  expect(seen[seen.length - 1]).toMatchObject({ ready: true, count: 0 });
});

test("follows my groups: a reload brings the new main currency", async () => {
  let answer: Handler = () => json(200, [group("flat", "ZAR", 50000)]);
  const { client } = fakeLedger({ "GET /groups": (req) => answer(req) });
  const { routes } = probe();
  await renderApp(routes, client, "/probe");
  expect(await screen.findByText("Main ZAR")).toBeTruthy();
  answer = () => json(200, [group("trip", "EUR", 2000)]);
  await fireEvent.press(screen.getByText("Reload"));
  expect(await screen.findByText("Main EUR")).toBeTruthy();
});

test("offline, the last copy keeps it ready in the same currency, and says it's a copy", async () => {
  let answer: Handler = () => json(200, [group("trip", "EUR", 2000)]);
  const { client } = fakeLedger({ "GET /groups": (req) => answer(req) });
  const { routes } = probe();
  await renderApp(routes, client, "/probe");
  expect(await screen.findByText("Main EUR")).toBeTruthy();
  await act(async () => {}); // the copy is saved
  expect(screen.getByText("Online")).toBeTruthy();
  answer = down;
  await fireEvent.press(screen.getByText("Reload"));
  expect(await screen.findByText("Offline copy")).toBeTruthy();
  expect(screen.getByText("Main EUR")).toBeTruthy();
});
