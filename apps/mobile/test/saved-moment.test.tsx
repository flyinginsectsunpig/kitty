import type { PlainDraft } from "@kitty/core";
import { act, fireEvent, renderHook, screen, waitFor, within } from "expo-router/testing-library";
import { AccessibilityInfo, Alert } from "react-native";
import type { AiClient } from "../src/ai";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import Overview from "../src/app/(app)/groups/[id]/index";
import Expense from "../src/app/(app)/groups/[id]/expenses/[expenseId]";
import NewExpense from "../src/app/(app)/groups/[id]/expenses/new";
import Home from "../src/app/(app)/(tabs)/home";
import { noteSaved, takeSaved, type SavedExpense } from "../src/groups/justSaved";
import { useSavedMoment } from "../src/groups/useSavedMoment";
import { fakeLedger, json, type Handler } from "./support/fake-ledger";
import { G, group, groupRoutes, ME, SAM } from "./support/group";
import { noDrafts } from "./support/no-drafts";
import { renderApp } from "./support/render-app";
import { openTellKitty, SENTENCE } from "./support/tell-kitty";

const hidden = { includeHiddenElements: true };
const OLD = "55555555-5555-4555-8555-555555555555";
const lunch: SavedExpense = { groupId: G, expenseId: "e9", amountMinor: 64000, currency: "ZAR", queued: false };

let announced: string[];
beforeEach(() => {
  announced = [];
  jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation((m) => void announced.push(m));
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(false);
  takeSaved(G); // nothing left over from another test
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.requireMock("expo-network").getNetworkStateAsync.mockResolvedValue({ isConnected: true, isInternetReachable: true });
});

test("what was saved is handed over once, and only to its own group", () => {
  noteSaved(lunch);
  expect(takeSaved(G)).toEqual(lunch);
  expect(takeSaved(G)).toBeNull();
  noteSaved(lunch);
  expect(takeSaved("another")).toBeNull(); // the page being left may still look; it must not take it
  expect(takeSaved(G)).toEqual(lunch);
});

describe("the moment", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  type P = { data: string | null; reduceMotion?: boolean };
  const start = async (first: P) => {
    const { result, rerender } = await renderHook(({ data, reduceMotion = false }: P) => useSavedMoment({ groupId: G, data, reduceMotion }), { initialProps: first });
    return { now: () => result.current, rerender };
  };
  const wait = (ms: number) => act(async () => void jest.advanceTimersByTime(ms));

  test("the old balance stays until the coin lands", async () => {
    const { now, rerender } = await start({ data: "old" });
    noteSaved(lunch);
    await act(async () => now().check());
    expect(now().coin).toEqual(lunch);
    await rerender({ data: "new" });
    expect(now()).toMatchObject({ shown: "old", litId: null });
    await act(async () => now().landed());
    expect(now()).toMatchObject({ shown: "new", coin: null, litId: "e9" });
    await wait(2100);
    expect(now().litId).toBeNull();
  });

  test("a slow reload: the old balance stays until the new one arrives, and the row lights then", async () => {
    const { now, rerender } = await start({ data: "old" });
    noteSaved(lunch);
    await act(async () => now().check());
    await act(async () => now().landed());
    await wait(5000);
    expect(now()).toMatchObject({ shown: "old", coin: null, litId: null });
    await rerender({ data: "new" });
    expect(now()).toMatchObject({ shown: "new", litId: "e9" });
  });

  test("it plays once", async () => {
    const { now } = await start({ data: "old" });
    noteSaved(lunch);
    await act(async () => now().check());
    await act(async () => now().landed());
    await act(async () => now().check());
    expect(now().coin).toBeNull();
  });

  test("leaving mid-flight goes straight to the newest", async () => {
    const { now, rerender } = await start({ data: "old" });
    noteSaved(lunch);
    await act(async () => now().check());
    await rerender({ data: "new" });
    await act(async () => now().cancel());
    expect(now()).toMatchObject({ shown: "new", coin: null, litId: null });
    await act(async () => now().check());
    expect(now().coin).toBeNull();
  });

  test("arriving before the page has loaded: the coin waits for it, and the figure never goes back", async () => {
    const { now, rerender } = await start({ data: null });
    noteSaved(lunch);
    await act(async () => now().check());
    expect(now().coin).toBeNull();
    await rerender({ data: "new" });
    expect(now()).toMatchObject({ shown: "new", coin: lunch });
    await act(async () => now().landed());
    expect(now()).toMatchObject({ shown: "new", litId: "e9" });
  });

  test("with animations removed there's no coin: the newest figures, and the row lit", async () => {
    const { now, rerender } = await start({ data: "old", reduceMotion: true });
    noteSaved(lunch);
    await act(async () => now().check());
    expect(now()).toMatchObject({ coin: null, shown: "old" });
    await rerender({ data: "new", reduceMotion: true });
    expect(now()).toMatchObject({ coin: null, shown: "new", litId: "e9" });
  });

  test("saved offline: the row lights as soon as the coin lands, with nothing to wait for", async () => {
    const { now } = await start({ data: "old" });
    noteSaved({ ...lunch, queued: true });
    await act(async () => now().check());
    await act(async () => now().landed());
    expect(now()).toMatchObject({ shown: "old", litId: "e9" });
  });
});

// In the app

const expense = (id: string, description: string, occurredOn: string) => ({
  id, description, category: "food", currency: "ZAR", amountMinor: 10000, occurredOn, createdAt: `${occurredOn}T10:00:00Z`, updatedAt: `${occurredOn}T10:00:00Z`, createdBy: ME, version: 1,
  payers: [{ memberId: ME, amountMinor: 10000 }], shares: [{ memberId: ME, amountMinor: 5000 }, { memberId: SAM, amountMinor: 5000 }],
  split: { method: "equal", participants: [{ memberId: ME, value: null }, { memberId: SAM, value: null }] },
});
const balance = (mine: number) => ({
  converted: null,
  currencies: [{
    currency: "ZAR", members: [{ memberId: ME, netMinor: mine }, { memberId: SAM, netMinor: -mine }],
    transfers: [mine < 0 ? { fromMemberId: ME, toMemberId: SAM, amountMinor: -mine } : { fromMemberId: SAM, toMemberId: ME, amountMinor: mine }],
  }],
});

const routes = {
  "(app)/(tabs)/home": Home,
  "(app)/groups/[id]/_layout": GroupLayout,
  "(app)/groups/[id]/index": Overview,
  "(app)/groups/[id]/expenses/new": NewExpense,
  "(app)/groups/[id]/expenses/[expenseId]": Expense,
};

const draft: PlainDraft = {
  intent: "expense", groupId: G, issues: [], members: [{ id: ME, displayName: "Zee" }, { id: SAM, displayName: "Sam" }], groups: [{ id: G, name: "Flat 4B" }], parsed: { kind: "expense" },
  expense: { description: "Lunch", category: "food", currency: "ZAR", amountMinor: 123456789, occurredOn: "2026-11-25", payerMemberId: ME, split: "equal", participants: [{ memberId: ME, name: "me", amountMinor: null }, { memberId: SAM, name: "Sam", amountMinor: null }] },
};

/** I owe R 50; once something has been posted, I'm owed R 70 and the list has `dated` on it under the id that was sent. */
async function start(url: string, { dated = "2026-11-20", listed = true, ...extra }: { dated?: string; listed?: boolean; routes?: Record<string, Handler> } = {}) {
  let sent: string | null = null;
  const old = expense(OLD, "Old one", "2026-11-25");
  const { client, calls } = fakeLedger(groupRoutes({
    "GET /groups": () => json(200, [{ id: G, name: "Flat 4B", baseCurrency: "ZAR", memberCount: 2, myNet: [] }]),
    [`GET /groups/${G}`]: () => json(200, group),
    [`GET /groups/${G}/balances`]: () => json(200, balance(sent ? 7000 : -5000)),
    [`GET /groups/${G}/table-sessions`]: () => json(200, []),
    [`GET /groups/${G}/recurring`]: () => json(200, []),
    [`GET /groups/${G}/expenses`]: () => json(200, { items: sent && listed ? [old, expense(sent, "Groceries", dated)] : [old], nextCursor: null }),
    [`GET /groups/${G}/expenses/${OLD}`]: () => json(200, old),
    [`PUT /groups/${G}/expenses/${OLD}`]: () => json(200, old),
    [`POST /groups/${G}/expenses`]: async (req) => ((sent = ((await req.clone().json()) as { id: string }).id), json(201, {})),
    ...extra.routes,
  }));
  const ai: AiClient = { ...noDrafts, parse: async () => ({ draft }), resolve: async () => ({ draft }), ask: async () => ({ error: "unexpected" }) };
  const { app } = await renderApp(routes, client, url, ai);
  return { app, calls };
}

const coin = () => screen.queryByTestId("flying-coin", hidden);
const lit = () => screen.queryAllByTestId("lit", hidden);
const long = { timeout: 4000 };

async function saveFromForm() {
  await fireEvent.press(await screen.findByRole("button", { name: "Add an expense" }));
  await fireEvent.changeText(await screen.findByLabelText("What was it for?"), "Groceries");
  await fireEvent.changeText(screen.getByLabelText("Amount"), "640");
  await fireEvent.press(screen.getByText(/^Save expense/));
}

test("from the form: the coin shows the whole amount, the old balance waits for it, then the new one and the lit row", async () => {
  await start(`/groups/${G}`);
  await screen.findByLabelText("Your balance: you owe R 50,00");
  await saveFromForm();
  await waitFor(() => expect(coin()).toHaveTextContent(/^R\s640,00$/), long);
  expect(screen.queryByTestId("flying-coin")).toBeNull(); // a screen reader isn't told about it
  expect(screen.getByLabelText("Your balance: you owe R 50,00")).toBeTruthy();
  expect(await screen.findByLabelText("Your balance: you're owed R 70,00", undefined, long)).toBeTruthy();
  expect(coin()).toBeNull();
  expect(lit()).toHaveLength(1);
  await waitFor(() => expect(announced).toEqual(["Saved.", "Your balance: you're owed R 70,00"]));
  await waitFor(() => expect(lit()).toHaveLength(0), long);
}, 15000);

test("an expense dated earlier lights up under its own day; nothing else does", async () => {
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true);
  await start(`/groups/${G}`, { dated: "2026-11-02" });
  await saveFromForm();
  await waitFor(() => expect(lit()).toHaveLength(1), long);
  expect(within(screen.getByTestId("day-2026-11-02")).getByTestId("lit", hidden)).toBeTruthy();
  expect(coin()).toBeNull();
});

test("one that isn't on the first page lights nothing and breaks nothing", async () => {
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true);
  await start(`/groups/${G}`, { listed: false });
  await saveFromForm();
  expect(await screen.findByLabelText("Your balance: you're owed R 70,00", undefined, long)).toBeTruthy();
  expect(lit()).toHaveLength(0);
});

test("telling Kitty drops the coin too, with every figure of a big amount", async () => {
  await start(`/groups/${G}`);
  await openTellKitty();
  await fireEvent.changeText(screen.getByLabelText(SENTENCE), "lunch");
  await fireEvent.press(screen.getByText("Go"));
  await fireEvent.press(await screen.findByText("Save"));
  await waitFor(() => expect(coin()).toHaveTextContent(/^R\s1\s234\s567,89$/), long);
});

test("from Home: the coin plays on the group's page, whose balance is the new one already", async () => {
  await start("/home");
  await fireEvent.changeText(await screen.findByLabelText(SENTENCE), "lunch");
  await fireEvent.press(screen.getByText("Go"));
  await fireEvent.press(await screen.findByText("Save"));
  await waitFor(() => expect(coin()).toBeTruthy(), long);
  expect(screen.getByLabelText("Your balance: you're owed R 70,00")).toBeTruthy();
});

test("dragging the page ends it at once, on the new figures", async () => {
  await start(`/groups/${G}`);
  await saveFromForm();
  await waitFor(() => expect(coin()).toBeTruthy(), long);
  await fireEvent(screen.getByTestId("screen"), "scrollBeginDrag");
  expect(coin()).toBeNull();
  expect(await screen.findByLabelText("Your balance: you're owed R 70,00")).toBeTruthy();
});

test("a failed reload: the old balance stays, the page says so, and the coin is gone", async () => {
  let loads = 0;
  await start(`/groups/${G}`, { routes: { [`GET /groups/${G}/balances`]: () => (++loads === 1 ? json(200, balance(-5000)) : json(500, { code: "unexpected" })) } });
  await saveFromForm();
  await waitFor(() => expect(coin()).toBeTruthy(), long);
  await waitFor(() => expect(coin()).toBeNull(), long);
  expect(screen.getByLabelText("Your balance: you owe R 50,00")).toBeTruthy();
  expect(screen.getByRole("alert")).toBeTruthy();
}, 15000);

test("offline: the coin plays, the balance stays, and the waiting row says it'll sync, with no pop-up", async () => {
  jest.requireMock("expo-network").getNetworkStateAsync.mockResolvedValue({ isConnected: true, isInternetReachable: true });
  const alert = jest.spyOn(Alert, "alert");
  await start(`/groups/${G}`, { routes: { [`POST /groups/${G}/expenses`]: () => Promise.reject(new TypeError("Network request failed")) } });
  await saveFromForm();
  await waitFor(() => expect(coin()).toBeTruthy(), long);
  const waiting = await screen.findByTestId("waiting-to-sync");
  await waitFor(() => expect(within(waiting).getByText("Saved. It'll sync when you're back online.")).toBeTruthy(), long);
  expect(within(waiting).getByTestId("lit", hidden)).toBeTruthy();
  expect(screen.getByLabelText("Your balance: you owe R 50,00")).toBeTruthy();
  expect(alert).not.toHaveBeenCalled();
  expect(announced).toEqual(["Saved. It'll sync when you're back online."]);
}, 15000);

test("no coin for an edit, or a save the ledger refused", async () => {
  await start(`/groups/${G}`, { routes: { [`POST /groups/${G}/expenses`]: () => json(400, { code: "validation_failed" }) } });
  await fireEvent.press(await screen.findByRole("link", { name: /^Old one/ }));
  await fireEvent.press(await screen.findByText(/^Save changes/));
  await screen.findByLabelText(/^Your balance/);
  expect(coin()).toBeNull();
  await saveFromForm();
  await screen.findByText("Some details aren't valid. Check the form and try again.");
  expect(takeSaved(G)).toBeNull();
  expect(coin()).toBeNull();
});

test("no coin for a repeating expense", async () => {
  await start(`/groups/${G}`, { routes: { [`POST /groups/${G}/recurring`]: () => json(201, {}) } });
  await fireEvent.press(await screen.findByRole("button", { name: "Add an expense" }));
  await fireEvent.changeText(await screen.findByLabelText("What was it for?"), "Rent");
  await fireEvent.changeText(screen.getByLabelText("Amount"), "640");
  await fireEvent.press(screen.getByLabelText(/^Repeat: /));
  await fireEvent.press(screen.getByText("Every month"));
  await fireEvent.press(screen.getByText(/^Save/));
  await screen.findByLabelText(/^Your balance/);
  expect(coin()).toBeNull();
  expect(announced).toEqual([]);
});
