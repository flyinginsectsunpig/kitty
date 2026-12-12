import type { BalancesDto } from "@kitty/api-client";
import { render } from "@testing-library/react-native";
import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import { router } from "expo-router";
import { AccessibilityInfo } from "react-native";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import Settle from "../src/app/(app)/groups/[id]/settle";
import { finish, payCards, type Paid } from "../src/groups/transfers";
import { AllSquare } from "../src/groups/Stamp";
import { fakeLedger, json, type Handler } from "./support/fake-ledger";
import { G, groupRoutes, ME, SAM } from "./support/group";
import { renderApp } from "./support/render-app";

const routes = { "(app)/groups/[id]/_layout": GroupLayout, "(app)/groups/[id]/settle": Settle, "(app)/groups/[id]/members": () => null };
const slow = { timeout: 4000 };

const iPay = { currency: "ZAR", members: [], transfers: [{ fromMemberId: ME, toMemberId: SAM, amountMinor: 5000 }] };
const samPays = { currency: "EUR", members: [], transfers: [{ fromMemberId: SAM, toMemberId: ME, amountMinor: 700 }] };
const square = { currency: "ZAR", members: [], transfers: [] };

let announced: string[];
let reduce: jest.SpyInstance;
beforeEach(() => {
  announced = [];
  jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation((m) => void announced.push(m));
  reduce = jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(false);
});
afterEach(() => jest.restoreAllMocks());

/** A group that owes `currencies` until it's paid, with every payment listed as the ledger would. */
async function open(before: object[], after: object[], extra: Record<string, Handler> = {}) {
  const posts = () => ledger.calls.filter((c) => c.method === "POST");
  const ledger = fakeLedger(
    groupRoutes({
      [`GET /groups/${G}/balances`]: () => json(200, { currencies: posts().length ? after : before }),
      [`GET /groups/${G}/fx-rate`]: () => json(200, { rate: "19", rateDate: "2026-11-20", source: "ecb" }),
      [`GET /groups/${G}/settlements`]: () =>
        json(200, posts().map(({ body }) => ({ payment: { ...body, createdAt: "2026-11-20T10:00:00Z" }, from: "Zee", to: "Sam", date: "2026-11-20", covers: [] }))),
      [`POST /groups/${G}/settlements`]: () => json(201, {}),
      ...extra,
    }),
  );
  await renderApp(routes, ledger.client, `/groups/${G}/settle`);
  await screen.findAllByText("Mark as paid");
  return { posts, calls: ledger.calls };
}
const stamp = () => screen.queryByTestId("paid-stamp");
const paidRow = () => screen.queryByRole("button", { name: /^You paid Sam R\s50,00, 20 Nov$/ });

test("the stamp comes only after the payment is saved", async () => {
  let save = () => {};
  await open([iPay], [square], { [`POST /groups/${G}/settlements`]: () => new Promise<Response>((done) => (save = () => done(json(201, {})))) });
  await fireEvent.press(screen.getByText("Mark as paid"));
  await act(async () => {});
  expect(stamp()).toBeNull();
  expect(announced).toEqual([]);

  await act(async () => save());
  expect(stamp()).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Mark as paid" })).toBeNull(); // nothing left to press on that card
  expect(announced).toEqual(["Payment recorded."]);
});

test("fetching the new figures doesn't bring up the pull-to-refresh spinner", async () => {
  let loads = 0;
  await open([iPay], [square], {
    [`GET /groups/${G}/balances`]: () => (++loads === 1 ? json(200, { currencies: [iPay] }) : new Promise<Response>(() => {})),
  });
  await fireEvent.press(screen.getByText("Mark as paid"));
  await waitFor(() => expect(loads).toBe(2));
  expect(screen.getByTestId("screen").props.refreshControl.props.refreshing).toBe(false);
});

test("a refused payment shows its error and no stamp", async () => {
  await open([iPay], [iPay], { [`POST /groups/${G}/settlements`]: () => json(400, { code: "fx_rate_invalid" }) });
  await fireEvent.press(screen.getByText("Mark as paid"));
  expect(await screen.findByText("That exchange rate doesn't look right.")).toBeTruthy();
  expect(stamp()).toBeNull();
  expect(screen.getByRole("button", { name: "Mark as paid" })).toBeTruthy();
});

test("the card stays until the stamp is done, then the payment is in Paid, never in both", async () => {
  const { calls } = await open([iPay, samPays], [samPays]);
  await fireEvent.press(screen.getAllByText("Mark as paid")[0]!);
  await waitFor(() => expect(calls.filter((c) => c.path === `/groups/${G}/settlements` && c.method === "GET")).toHaveLength(2));
  await act(async () => {});
  // The new figures are in, and the paw is still at work.
  expect(stamp()).toBeTruthy();
  expect(screen.getByText("You pay Sam")).toBeTruthy();
  expect(paidRow()).toBeNull();

  await waitFor(() => expect(paidRow()).toBeTruthy(), slow);
  expect(screen.queryByText("You pay Sam")).toBeNull();
  expect(stamp()).toBeNull();
  expect(screen.getByText("Sam pays you")).toBeTruthy();
});

test("another payment can be marked while one is being stamped", async () => {
  const { posts } = await open([iPay, samPays], [samPays]);
  await fireEvent.press(screen.getAllByText("Mark as paid")[0]!);
  await waitFor(() => expect(stamp()).toBeTruthy());
  await fireEvent.press(screen.getByRole("button", { name: "Mark as paid" }));
  await waitFor(() => expect(posts()).toHaveLength(2));
  expect(posts()[1]!.body).toMatchObject({ currency: "EUR", amountMinor: 700 });
});

test("the last one lands All square; a group that's already square has it standing still", async () => {
  await open([iPay], [square]);
  expect(screen.queryByText("All square")).toBeNull();
  await fireEvent.press(screen.getByText("Mark as paid"));
  await waitFor(() => expect(screen.getByText("All square")).toBeTruthy(), slow);
  expect(screen.getByTestId("all-square-landing")).toBeTruthy();
  expect(screen.getByText("Nobody owes anybody anything.")).toBeTruthy();
  expect(paidRow()).toBeTruthy();

  await render(<AllSquare land={false} />);
  expect(screen.getByText("All square")).toBeTruthy();
  expect(screen.queryByTestId("all-square-landing")).toBeNull();
});

test("remove animations: the stamp shows still, then the list updates", async () => {
  reduce.mockResolvedValue(true);
  await open([iPay], [square]);
  await fireEvent.press(screen.getByText("Mark as paid"));
  await waitFor(() => expect(stamp()).toBeTruthy());
  expect(screen.queryByTestId("stamping-paw", { includeHiddenElements: true })).toBeNull();
  await waitFor(() => expect(paidRow()).toBeTruthy(), slow);
  expect(screen.getByText("All square")).toBeTruthy();
  expect(screen.queryByTestId("all-square-landing")).toBeNull();
});

test("leaving mid-stamp and coming back shows the plain list", async () => {
  await open([iPay, samPays], [samPays]);
  await fireEvent.press(screen.getAllByText("Mark as paid")[0]!);
  await waitFor(() => expect(stamp()).toBeTruthy());
  await fireEvent.press(screen.getByRole("tab", { name: "People" }));
  await waitFor(() => expect(stamp()).toBeNull());
  await act(async () => router.replace(`/groups/${G}/settle`));
  expect(await screen.findByText("Sam pays you")).toBeTruthy();
  expect(stamp()).toBeNull();
  expect(screen.queryByText("You pay Sam")).toBeNull();
  await waitFor(() => expect(paidRow()).toBeTruthy());
});

test("paid, but the new figures can't be fetched: it can't be paid twice, and Try again brings them", async () => {
  let saved = false;
  let down = true;
  await open([iPay], [], {
    [`GET /groups/${G}/balances`]: () => {
      if (saved && down) throw new TypeError("Network request failed");
      return json(200, { currencies: saved ? [square] : [iPay] });
    },
    [`POST /groups/${G}/settlements`]: () => {
      saved = true;
      return json(201, {});
    },
  });
  await fireEvent.press(screen.getByText("Mark as paid"));
  await waitFor(() => expect(stamp()).toBeTruthy());
  const again = await waitFor(() => screen.getByRole("button", { name: "Try again" }), slow);
  expect(screen.queryByText("Mark as paid")).toBeNull();
  expect(screen.queryByText("All square")).toBeNull(); // not until the ledger says so

  down = false;
  await fireEvent.press(again);
  expect(await screen.findByText("All square")).toBeTruthy();
});

describe("which cards are on show", () => {
  const stale = { currencies: [iPay, samPays, { currency: "USD", members: [], transfers: [{ fromMemberId: "a", toMemberId: "b", amountMinor: 1 }] }], converted: null } as unknown as BalancesDto;
  const paid = (key: number, at: number, seen: BalancesDto): Paid => {
    const card = payCards(stale, ME, [])[key]!;
    return { transfer: card.transfer, key: card.key, settlementId: `s${key}`, at, seen, done: false };
  };
  const names = (cards: ReturnType<typeof payCards>) => cards.map((c) => `${c.transfer.currency}${c.stamped ? "*" : ""}`);

  test("a paid card keeps its place, once, whether or not the new figures are in", () => {
    const fresh = { ...stale, currencies: stale.currencies.slice(0, 1).concat(stale.currencies.slice(2)) } as BalancesDto;
    expect(names(payCards(stale, ME, [paid(1, 1, stale)]))).toEqual(["ZAR", "EUR*", "USD"]);
    expect(names(payCards(fresh, ME, [paid(1, 1, stale)]))).toEqual(["ZAR", "EUR*", "USD"]);
  });

  test("when one of two is done, the other stays where it was", () => {
    const fresh = { ...stale, currencies: stale.currencies.slice(2) } as BalancesDto;
    const both = [paid(0, 0, stale), paid(1, 1, stale)];
    expect(names(payCards(fresh, ME, both))).toEqual(["ZAR*", "EUR*", "USD"]);
    expect(names(payCards(fresh, ME, finish(both, both[0]!.key)))).toEqual(["EUR*", "USD"]);
  });

  test("the same payment coming round again is a card of its own", () => {
    const again = { ...stale } as BalancesDto;
    const cards = payCards(again, ME, [paid(0, 0, stale)]);
    expect(names(cards)).toEqual(["ZAR*", "ZAR", "EUR", "USD"]);
    expect(cards[0]!.key).not.toBe(cards[1]!.key);
  });
});
