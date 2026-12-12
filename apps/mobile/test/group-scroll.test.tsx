import { fireEvent, screen, waitFor } from "expo-router/testing-library";
import { AccessibilityInfo, StyleSheet } from "react-native";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import Overview from "../src/app/(app)/groups/[id]/index";
import { nextFold, OPEN, type Fold } from "../src/groups/scroll";
import { fakeLedger, json } from "./support/fake-ledger";
import { G, groupRoutes, ME, SAM } from "./support/group";
import { renderApp } from "./support/render-app";

const hidden = { includeHiddenElements: true };

describe("when the bar at the bottom folds", () => {
  const go = (from: Fold, ...ys: number[]) => ys.reduce((f, y) => nextFold(f, y, 3000, 800), from);

  test("after 24 down, not 23", () => {
    expect(go(OPEN, 23).folded).toBe(false);
    expect(go(OPEN, 24).folded).toBe(true);
    const midPage = go(OPEN, 200, 150); // folded on the way down, opened on the way up
    expect(midPage.folded).toBe(false);
    expect(go(midPage, 173).folded).toBe(false);
    expect(go(midPage, 174).folded).toBe(true);
  });

  test("opens after 24 up, not 23", () => {
    const folded = go(OPEN, 500);
    expect(go(folded, 477).folded).toBe(true);
    expect(go(folded, 476).folded).toBe(false);
  });

  test("a wobbling finger changes nothing", () => {
    const folded = go(OPEN, 500);
    expect(go(folded, 490, 500, 490, 500, 490).folded).toBe(true);
    const open = go(folded, 470);
    expect(go(open, 480, 470, 480, 470, 480).folded).toBe(false);
  });

  test("slow drags add up", () => {
    expect(go(OPEN, 9, 14, 19, 23).folded).toBe(false);
    expect(go(OPEN, 9, 14, 19, 24, 29, 34).folded).toBe(true);
  });

  test("always open at the top", () => {
    expect(go(OPEN, 25, 8).folded).toBe(false);
    expect(nextFold(OPEN, -40, 3000, 800).folded).toBe(false);
  });

  test("always open on a page too short to need it", () => {
    expect(nextFold(OPEN, 60, 879, 800).folded).toBe(false);
    expect(nextFold(OPEN, 60, 880, 800).folded).toBe(true);
    expect(nextFold({ folded: true, from: 60 }, 60, 879, 800).folded).toBe(false);
  });

  test("bouncing past the end changes nothing", () => {
    const folded = go(OPEN, 2200);
    expect(go(folded, 2260, 2230, 2200)).toEqual(folded);
    const open = go(folded, 2170);
    expect(nextFold(open, 2240, 3000, 800)).toEqual(open);
  });
});

const expense = (n: number, occurredOn: string) => ({
  id: `e${n}`, description: `Expense ${n}`, category: "food", currency: "ZAR", amountMinor: 1000, occurredOn, createdAt: `${occurredOn}T10:00:00Z`, version: 1,
  payers: [{ memberId: ME, amountMinor: 1000 }], shares: [{ memberId: ME, amountMinor: 500 }, { memberId: SAM, amountMinor: 500 }], split: { method: "equal", participants: [] },
});

const balance = (mine: number) => ({
  converted: null,
  currencies: mine === 0 ? [] : [{
    currency: "ZAR",
    members: [{ memberId: ME, netMinor: mine }, { memberId: SAM, netMinor: -mine }],
    transfers: [mine < 0 ? { fromMemberId: ME, toMemberId: SAM, amountMinor: -mine } : { fromMemberId: SAM, toMemberId: ME, amountMinor: mine }],
  }],
});

async function open({ mine = -5000, items = [expense(1, "2026-11-25"), expense(2, "2026-11-24")] as unknown[], older = [] as unknown[] } = {}) {
  const pages = [{ items, nextCursor: older.length > 0 ? "next" : null }, { items: older, nextCursor: null }];
  const { client } = fakeLedger(groupRoutes({
    [`GET /groups/${G}/balances`]: () => json(200, balance(mine)),
    [`GET /groups/${G}/table-sessions`]: () => json(200, []),
    [`GET /groups/${G}/recurring`]: () => json(200, []),
    [`GET /groups/${G}/expenses`]: () => json(200, pages.shift() ?? { items: [], nextCursor: null }),
  }));
  await renderApp({ "(app)/groups/[id]/_layout": GroupLayout, "(app)/groups/[id]/index": Overview }, client, `/groups/${G}`);
  await screen.findByTestId(/^cat-/, hidden);
}

const scrollTo = (y: number) =>
  fireEvent.scroll(screen.getByTestId("screen"), { nativeEvent: { contentOffset: { x: 0, y }, contentSize: { width: 360, height: 3000 }, layoutMeasurement: { width: 360, height: 800 } } });
const box = () => screen.queryByRole("button", { name: "Tell Kitty" });
const moves = (testID: string) => StyleSheet.flatten(screen.getByTestId(testID, hidden).props.style).transform !== undefined;

describe("the Overview", () => {
  const reduce = (on: boolean) => jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(on);
  beforeEach(() => void reduce(false));
  afterEach(() => jest.restoreAllMocks());

  test("scrolling down folds the bar into the +, and scrolling up brings it back", async () => {
    await open();
    expect(box()).toBeTruthy();
    await scrollTo(200);
    await waitFor(() => expect(box()).toBeNull());
    expect(screen.getByRole("button", { name: "Add an expense" })).toBeEnabled();
    await scrollTo(150);
    await waitFor(() => expect(box()).toBeTruthy());
  });

  test("the cat ducks and the small amount slides", async () => {
    await open();
    expect(moves("cat-tail")).toBe(true);
    expect(moves("small-amount")).toBe(true);
  });

  test("with animations removed the bar stays open and nothing moves", async () => {
    reduce(true);
    await open();
    await waitFor(() => expect(moves("cat-tail")).toBe(false));
    expect(moves("small-amount")).toBe(false);
    await scrollTo(200);
    expect(box()).toBeTruthy();
  });

  test.each([
    ["what I owe", { mine: -5000 }, /^R\s50,00$/],
    ["what I'm owed", { mine: 7000 }, /^R\s70,00$/],
    ["square", { mine: 0 }, /^Square$/],
  ])("the title bar's small line: %s", async (_name, data, text) => {
    await open(data);
    expect(screen.getByTestId("small-amount", hidden)).toHaveTextContent(text);
  });

  test("a new group has no small line", async () => {
    await open({ mine: 0, items: [] });
    expect(screen.queryByTestId("small-amount", hidden)).toBeNull();
  });

  test("a screen reader hears the balance once", async () => {
    await open();
    expect(screen.getAllByLabelText(/^Your balance/)).toHaveLength(1);
    expect(screen.queryByTestId("small-amount")).toBeNull();
  });

  test("the day headings are what sticks, also after older expenses", async () => {
    await open({ older: [expense(3, "2026-11-20")] });
    const stuck = () => {
      const list = screen.getByTestId("screen");
      return list.props.stickyHeaderIndices as number[];
    };
    expect(stuck()).toEqual([2, 4]);
    await fireEvent.press(screen.getByRole("button", { name: "Older expenses" }));
    await screen.findByText("Expense 3");
    expect(stuck()).toEqual([2, 4, 6]);
  });
});
