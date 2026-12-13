import { screen, waitFor } from "expo-router/testing-library";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import Overview from "../src/app/(app)/groups/[id]/index";
import Groups from "../src/app/(app)/(tabs)/groups";
import { readCache, writeCache } from "../src/offline/cache";
import { fakeLedger, json, type Handler } from "./support/fake-ledger";
import { G, group, groupRoutes, ME, SAM } from "./support/group";
import { renderApp } from "./support/render-app";

const routes = { "(app)/(tabs)/groups": Groups, "(app)/groups/[id]/_layout": GroupLayout, "(app)/groups/[id]/index": Overview };
const USER = "test-user"; // render-app's signed-in user

const summaries = [{ id: G, name: "Flat 4B", baseCurrency: "ZAR", memberCount: 2, myNet: [{ currency: "ZAR", netMinor: -5000 }] }];
const balances = { currencies: [{ currency: "ZAR", members: [{ memberId: ME, netMinor: -5000 }, { memberId: SAM, netMinor: 5000 }], transfers: [] }], converted: null };
const home = { balances, tables: [], first: { items: [], nextCursor: null }, recurring: [] };

/** The routes a group page loads; `down` makes every request fail like a dropped connection. */
function ledger(extra: Record<string, Handler> = {}, down = false) {
  const all: Record<string, Handler> = groupRoutes({
    "GET /groups": () => json(200, summaries),
    [`GET /groups/${G}/balances`]: () => json(200, balances),
    [`GET /groups/${G}/table-sessions`]: () => json(200, []),
    [`GET /groups/${G}/recurring`]: () => json(200, []),
    [`GET /groups/${G}/expenses`]: () => json(200, { items: [], nextCursor: null }),
    ...extra,
  });
  return fakeLedger(Object.fromEntries(
    Object.entries(all).map(([k, h]) => [k, (req: Request) => (down ? Promise.reject(new TypeError("Network request failed")) : h(req))]),
  ));
}

test("an online load saves a copy of each screen for this user", async () => {
  await renderApp(routes, ledger().client, `/groups/${G}`);
  expect(await screen.findByLabelText(/^Your balance: you owe R\s50,00$/)).toBeTruthy();
  await waitFor(async () => expect(await readCache(USER, `group-home:${G}`)).not.toBeNull());
  expect((await readCache<{ group: { id: string } }>(USER, `group:${G}`))?.data.group.id).toBe(G);
  expect(screen.queryByText(/^Offline · last updated/)).toBeNull();
});

test("the group page opens offline from the last copy, saying when it's from", async () => {
  await writeCache(USER, `group:${G}`, { group, userId: "user-me" });
  await writeCache(USER, `group-home:${G}`, home);
  await renderApp(routes, ledger({}, true).client, `/groups/${G}`); // reopened with no connection
  expect(await screen.findByLabelText(/^Your balance: you owe R\s50,00$/)).toBeTruthy();
  expect(screen.getByText(/^Offline · last updated \d{2}:\d{2}$/)).toBeTruthy();
});

test("a cold start offline shows the groups list from the last copy", async () => {
  await writeCache(USER, "groups", summaries);
  await renderApp(routes, ledger({}, true).client, "/groups");
  expect(await screen.findByText("Flat 4B")).toBeTruthy();
  expect(screen.getByText(/^Offline · last updated/)).toBeTruthy();
});

test("offline with no copy shows the usual connection error", async () => {
  await renderApp(routes, ledger({}, true).client, "/groups");
  expect(await screen.findByText("Try again")).toBeTruthy();
  expect(screen.queryByText(/^Offline · last updated/)).toBeNull();
});

test("a group that now 404s online forgets its copy and says not found", async () => {
  await writeCache(USER, `group:${G}`, { group, userId: "user-me" });
  await renderApp(routes, ledger({ [`GET /groups/${G}`]: () => json(404, { code: "not_found" }) }).client, `/groups/${G}`);
  expect(await screen.findByText("We couldn't find that.")).toBeTruthy();
  expect(screen.queryByLabelText(/^Your balance: you owe R\s50,00$/)).toBeNull();
  await waitFor(async () => expect(await readCache(USER, `group:${G}`)).toBeNull());
});
