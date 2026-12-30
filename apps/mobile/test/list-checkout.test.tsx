import { planResources } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import { randomUUID } from "expo-crypto";
import type { ComponentProps } from "react";
import { Dimensions, StyleSheet } from "react-native";
import { AuthProvider } from "../src/auth/AuthProvider";
import { LedgerProvider } from "../src/ledger";
import { ListCheckout } from "../src/plans/ListCheckout";
import { createCheckoutSubmitter, MESSAGES, type CheckoutSubmitter } from "../src/plans/listCheckoutModel";
import { unbroken } from "../src/plans/planTextFit";
import { SLIP_MESSAGES, type SlipRead, type SlipSource } from "../src/plans/slipTotal";
import { fakeLedger, json } from "./support/fake-ledger";
import { fakeAuthClient, memoryStore } from "./support/render-app";

// Done shopping on its own: the real form, model and typed plan client, over a fake ledger with mocked callbacks (the
// slip reader among them: test/list-screen.test.tsx reads through the real one, to the native edge).

const G = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";
const ME = "33333333-3333-4333-8333-333333333333";
const BOB = "33333333-3333-4333-8333-333333333334";
const MILK = "44444444-4444-4444-8444-444444444441";
const EGGS = "44444444-4444-4444-8444-444444444442";
const BREAD = "44444444-4444-4444-8444-444444444443";
const POT = "66666666-6666-4666-8666-666666666661";
const FOOD = "77777777-7777-4777-8777-777777777771";
const TRIP = "77777777-7777-4777-8777-777777777772";
const OLD = "77777777-7777-4777-8777-777777777773";
const SHUT = "77777777-7777-4777-8777-777777777774";
const plansPath = `/groups/${G}/plans`;
const checkoutPath = `${plansPath}/${P}/checkout`;
const OFFLINE = "Couldn't reach Kitty. Check your connection, then try again.";
const R = (minor: number) => formatMoney(minor, "ZAR");
/** A groceries list's shop with no budget chosen, in a month with no monthly groceries budget. */
const UNCOUNTED = "No budget chosen: it's Groceries spending, and no open monthly Groceries budget counts it this month.";
/** Whitespace as the queries normalize it: the amount's no-break space is a plain one. */
const plain = (text: string) => text.replace(/\s+/g, " ").trim();
// After South African midnight, while the UTC runner is still on the previous day.
const TODAY = "2026-12-15";
beforeEach(() => {
  jest.useFakeTimers({ now: new Date("2026-12-14T22:30:00Z"), advanceTimers: true });
});
afterEach(() => {
  jest.useRealTimers();
});
const MONTH = `${TODAY.slice(0, 7)}-01`;

type Item = { id: string; text: string; quantity: number | null; estimatedPriceMinor: number | null; addedById: string; position: number; ticked: boolean };
type Answer = { status: number; body: unknown };

const plan = (over: Record<string, unknown>) => ({
  id: P, kind: "list", title: "Saturday shop", category: "groceries", targetMinor: null, usedMinor: 0, remainingMinor: null, dueOn: null,
  monthly: false, estimated: false, claimedBy: null, holderId: null, closed: false, custody: null, pledgedMinor: 0, askPerMemberMinor: null,
  askLeftMinor: null, budgetPeriod: null, budgetEndsOn: null, ...over,
});

/**
 * This month's groceries and a transport budget for a trip until today, both covering a shop today; an old month's and a
 * closed one, neither. The list is groceries.
 */
const budgets = () => [
  plan({ id: FOOD, kind: "budget", title: "Groceries", targetMinor: 300000, dueOn: MONTH, budgetPeriod: "monthly" }),
  plan({ id: TRIP, kind: "budget", title: "Cape trip", category: "transport", targetMinor: 500000, dueOn: MONTH, budgetPeriod: "until", budgetEndsOn: TODAY }),
  plan({ id: OLD, kind: "budget", title: "Old food", targetMinor: 300000, dueOn: "2000-01-01", budgetPeriod: "monthly" }),
  plan({ id: SHUT, kind: "budget", title: "Shut food", targetMinor: 300000, dueOn: MONTH, budgetPeriod: "monthly", closed: true }),
];

/**
 * One group with one list and a pot Alice holds, and `budgets` among its plans. A checkout keyed as before replays its
 * stored answer; `drop` loses the next one before ("before") or after ("after") it lands, `hold` keeps checkouts waiting,
 * `answer` scripts the next reply.
 */
function shopServer(kind = "standard") {
  const state = {
    version: 7,
    kind,
    currency: "ZAR",
    /** The group's other member's name. */
    bob: "Bob",
    member: true,
    down: false,
    budgets: [] as ReturnType<typeof plan>[],
    drop: null as "before" | "after" | null,
    hold: null as Promise<void> | null,
    answer: null as Answer | null,
    applied: [] as any[],
    seen: new Map<string, Answer>(),
    items: [
      { id: MILK, text: "Milk", quantity: 2, estimatedPriceMinor: 2999, addedById: ME, position: 0, ticked: true },
      { id: EGGS, text: "Eggs", quantity: 1, estimatedPriceMinor: 4599, addedById: ME, position: 1, ticked: true },
      { id: BREAD, text: "Bread", quantity: null, estimatedPriceMinor: null, addedById: BOB, position: 2, ticked: false },
    ] as Item[],
  };
  const detail = () => ({
    version: state.version, currency: state.currency, month: "2026-12", meId: ME, missingRates: 0, activity: [], plan: plan({}),
    items: state.items.map((i) => ({ ...i })),
  });
  const member = (id: string, displayName: string) => ({ id, displayName, userId: id, isPlaceholder: false, paymentDetails: null });
  const reach = () => {
    if (state.down) throw new TypeError("Network request failed");
    return state.member ? null : json(404, { code: "not_found" });
  };
  const ledger = fakeLedger({
    [`GET /groups/${G}`]: async () => reach() ?? json(200, {
      id: G, name: "Flat 4", baseCurrency: "ZAR", colour: null, kind: state.kind, coordinatorMemberId: null, members: [member(ME, "Alice"), member(BOB, state.bob)],
    }),
    [`GET ${plansPath}`]: async () => reach() ?? json(200, {
      version: state.version, currency: "ZAR", month: TODAY.slice(0, 7), household: state.kind === "household", coordinatorId: null, meId: ME, missingRates: 0,
      plans: [plan({}), plan({ id: POT, kind: "pot", title: "Food kitty", custody: "holder", holderId: ME, usedMinor: 50000 }), ...state.budgets],
    }),
    [`GET ${plansPath}/${P}`]: async () => reach() ?? json(200, detail()),
    [`POST ${checkoutPath}`]: async (req) => {
      await state.hold;
      const refused = reach();
      if (refused) return refused;
      const once = state.answer;
      state.answer = null;
      if (once) return json(once.status, once.body);
      if (state.drop === "before") {
        state.drop = null;
        throw new TypeError("Network request failed");
      }
      const key = req.headers.get("Idempotency-Key")!;
      const stored = state.seen.get(key);
      if (stored) return json(stored.status, stored.body);
      const body = await req.json();
      let out: Answer;
      if (body.version !== state.version) out = { status: 409, body: { code: "plan_changed" } };
      else {
        state.applied.push(body);
        state.version += 1;
        state.items = state.items.filter((i) => !i.ticked).map((i, position) => ({ ...i, position }));
        out = { status: 200, body: detail() };
      }
      state.seen.set(key, out);
      if (state.drop === "after") {
        state.drop = null;
        throw new TypeError("Network request failed");
      }
      return json(out.status, out.body);
    },
  });
  const checkouts = () => ledger.calls.filter((c) => c.method === "POST" && c.path === checkoutPath);
  const reads = (path: string) => ledger.calls.filter((c) => c.method === "GET" && c.path === path).length;
  return { ...ledger, state, checkouts, reads };
}

type Server = ReturnType<typeof shopServer>;
type Props = ComponentProps<typeof ListCheckout>;

async function open(server: Server, over: Partial<Props> = {}) {
  const plans = planResources(server.client, G, randomUUID);
  const net = { online: true };
  const submitter: CheckoutSubmitter = over.submitter ?? createCheckoutSubmitter({ start: (r) => plans.checkout(P, r), online: () => net.online });
  const props: Props = {
    groupId: G, planId: P, plans, submitter, connected: true, waitingTicks: 0, shownVersion: server.state.version,
    onFresh: jest.fn(), onDone: jest.fn(), onGone: jest.fn(), onClose: jest.fn(), ...over,
  };
  const auth = { client: fakeAuthClient(), store: memoryStore() };
  const ui = (p: Props) => (
    <AuthProvider client={auth.client} store={auth.store}>
      <LedgerProvider client={server.client}>
        <ListCheckout {...p} />
      </LedgerProvider>
    </AuthProvider>
  );
  const view = await render(ui(props));
  return { props, submitter, net, rerender: (next: Partial<Props>) => view.rerender(ui({ ...props, ...next })) };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => fireEvent.press(button(name));
const total = (text: string) => fireEvent.changeText(screen.getByLabelText("Total paid"), text);
const record = /^Record the shop: /;
const again = "Send the same shop again";

/** The form loaded, the total typed and the review open. */
async function reviewed(amount = "184,50", destination?: string) {
  await screen.findByText("2 ticked items");
  await total(amount);
  if (destination) await fireEvent.press(screen.getByRole("radio", { name: destination }));
  await press("Review");
}

describe("the form", () => {
  test("loads the group's members, currency and pots, and offers only what's ticked", async () => {
    const server = shopServer();
    const { props } = await open(server);
    expect(await screen.findByText("2 ticked items")).toBeTruthy();
    expect(screen.getByText("Milk × 2, Eggs")).toBeTruthy();
    expect(screen.getByText("Unticked items stay on the list.")).toBeTruthy();
    expect(screen.getByText("Total paid (ZAR)")).toBeTruthy();
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    expect(screen.getByRole("radio", { name: "Split with the group" })).toBeSelected();
    expect(screen.getByRole("radio", { name: "From Food kitty" })).toBeTruthy();
    expect(screen.queryByRole("radio", { name: "Household · I paid" })).toBeNull();
    expect(props.onFresh).toHaveBeenCalledWith(expect.objectContaining({ version: 7 }));
    expect([server.reads(`/groups/${G}`), server.reads(plansPath), server.reads(`${plansPath}/${P}`)]).toEqual([1, 1, 1]);
    expect(server.checkouts()).toHaveLength(0);
  });

  test("a total that isn't a positive amount is refused before any review", async () => {
    await open(shopServer());
    await reviewed("0");
    expect(await screen.findByText(MESSAGES.amount)).toBeTruthy();
    expect(screen.queryByRole("button", { name: record })).toBeNull();
  });

  test("a pot pays only up to what it holds", async () => {
    await open(shopServer());
    await reviewed("600", "From Food kitty");
    expect(await screen.findByText(`Food kitty holds ${R(50000)}. Choose another way to pay.`)).toBeTruthy();
  });

  test("a household offers I paid, owing nobody", async () => {
    const server = shopServer("household");
    await open(server);
    await reviewed("184,50", "Household · I paid");
    expect(await screen.findByText("Yours alone. Nobody owes anything.")).toBeTruthy();
    await press(record);
    await waitFor(() => expect(server.checkouts()).toHaveLength(1));
    expect(server.checkouts()[0]!.body).toMatchObject({ mode: "household", weights: null, potId: null, amountMinor: 18450 });
  });

  test("the list and the group disagreeing on the currency is refused, with a way to try again", async () => {
    const server = shopServer();
    server.state.currency = "EUR";
    await open(server);
    expect(await screen.findByText(MESSAGES.currency)).toBeTruthy();
    expect(button("Load the shop again")).toBeTruthy();
    expect(screen.queryByText("2 ticked items")).toBeNull();
  });

  test("no connection on the way in: the reason, and a way to try again", async () => {
    const server = shopServer();
    server.state.down = true;
    await open(server);
    expect(await screen.findByText(OFFLINE)).toBeTruthy();
    server.state.down = false;
    await press("Load the shop again");
    expect(await screen.findByText("2 ticked items")).toBeTruthy();
  });

  test("removed from the group: gone, with nothing to fill in", async () => {
    const server = shopServer();
    server.state.member = false;
    const { props } = await open(server);
    await waitFor(() => expect(props.onGone).toHaveBeenCalledTimes(1));
    expect(screen.queryByLabelText("Total paid")).toBeNull();
  });
});

describe("the slip", () => {
  const reader = (read: SlipRead = { kind: "total", minor: 21999 }) => jest.fn<Promise<SlipRead>, [SlipSource, string]>(async () => read);
  /** A read that stays out until `land` gives its answer. */
  const held = () => {
    const out: { land: (read: SlipRead) => void } = { land: () => {} };
    const readSlip = jest.fn<Promise<SlipRead>, [SlipSource, string]>(() => new Promise((r) => (out.land = r)));
    return { readSlip, land: (read: SlipRead) => act(async () => out.land(read)) };
  };
  const checked = () => screen.getByRole("checkbox", { name: "I've checked this total against the slip" });
  const box = () => screen.getByLabelText("Total paid").props.value;
  async function readFrom(source = "Take a photo of the slip") {
    await screen.findByText("2 ticked items");
    await press("Read the slip");
    await press(source);
  }

  test("asked for first and said to stay on the phone; its total fills the box, stays editable, and must be checked before the review", async () => {
    const server = shopServer();
    const readSlip = reader();
    await open(server, { readSlip });
    await screen.findByText("2 ticked items");
    await press("Read the slip");
    expect(screen.getByText(SLIP_MESSAGES.privacy)).toBeTruthy();
    expect(readSlip).not.toHaveBeenCalled(); // nothing opens until the shopper picks camera or photo
    await press("Take a photo of the slip");
    await waitFor(() => expect(checked()).not.toBeChecked());
    expect(readSlip).toHaveBeenCalledWith("camera", "ZAR");
    expect(box()).toBe(R(21999));
    expect(screen.getByText(SLIP_MESSAGES.check)).toBeTruthy();
    await press("Review");
    expect(await screen.findByText(MESSAGES.review)).toBeTruthy();
    await total("219,90");
    await press("Review");
    expect(await screen.findByText(MESSAGES.review)).toBeTruthy(); // editing it isn't checking it
    await fireEvent.press(checked());
    expect(checked()).toBeChecked();
    await press("Review");
    expect(await screen.findByRole("button", { name: `Record the shop: ${R(21990)}` })).toBeTruthy();
    expect(server.checkouts()).toHaveLength(0); // only the confirm sends it
    await press(record);
    await waitFor(() => expect(server.checkouts()).toHaveLength(1));
    expect(server.checkouts()[0]!.body).toMatchObject({ amountMinor: 21990, note: null });
  });

  test("a chosen photo is read the same way; not now reads nothing", async () => {
    const readSlip = reader();
    await open(shopServer(), { readSlip });
    await screen.findByText("2 ticked items");
    await press("Read the slip");
    await press("Type the total instead");
    expect(screen.queryByText(SLIP_MESSAGES.privacy)).toBeNull();
    expect(readSlip).not.toHaveBeenCalled();
    await readFrom("Choose a photo of the slip");
    await waitFor(() => expect(box()).toBe(R(21999)));
    expect(readSlip).toHaveBeenCalledWith("library", "ZAR");
  });

  test.each<[string, SlipRead, string]>([
    ["no total", { kind: "none" }, SLIP_MESSAGES.none],
    ["two totals", { kind: "conflict" }, SLIP_MESSAGES.conflict],
    ["another currency", { kind: "currency" }, "The slip's total isn't in ZAR. Type the total in ZAR instead."],
    ["the camera refused", { kind: "denied" }, SLIP_MESSAGES.denied],
    ["a build that can't read", { kind: "unsupported" }, SLIP_MESSAGES.unsupported],
    ["a total that isn't a usable amount", { kind: "total", minor: 1.5 }, SLIP_MESSAGES.none],
  ])("%s: says so, proposes nothing, and the total is typed as usual", async (_, read, message) => {
    const server = shopServer();
    await open(server, { readSlip: reader(read) });
    await readFrom();
    expect(await screen.findByText(message)).toBeTruthy();
    expect(box()).toBe("");
    expect(screen.queryByRole("checkbox")).toBeNull();
    await total("184,50");
    await press("Review");
    await press(record);
    await waitFor(() => expect(server.checkouts()).toHaveLength(1));
    expect(server.checkouts()[0]!.body.amountMinor).toBe(18450);
  });

  test("a slip that can't be read says so; backing out changes nothing", async () => {
    const readSlip = reader({ kind: "cancelled" }).mockRejectedValueOnce(new Error("blurry"));
    await open(shopServer(), { readSlip });
    await readFrom();
    expect(await screen.findByText(SLIP_MESSAGES.failed)).toBeTruthy();
    await press("Read the slip");
    await press("Take a photo of the slip");
    await waitFor(() => expect(readSlip).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(SLIP_MESSAGES.failed)).toBeNull());
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(box()).toBe("");
  });

  test("one read at a time: while it's out, another can't start", async () => {
    const { readSlip, land } = held();
    await open(shopServer(), { readSlip });
    await readFrom();
    expect(button("Read the slip")).toBeBusy();
    await press("Read the slip");
    expect(screen.queryByText(SLIP_MESSAGES.privacy)).toBeNull();
    await land({ kind: "total", minor: 5000 });
    expect(readSlip).toHaveBeenCalledTimes(1);
    expect(box()).toBe(R(5000));
    expect(button("Read the slip")).not.toBeBusy();
  });

  test("a read that lands after the total was typed or reviewed is let go", async () => {
    const typed = held();
    await open(shopServer(), { readSlip: typed.readSlip });
    await readFrom();
    await total("184,50");
    await typed.land({ kind: "total", minor: 21999 });
    expect(box()).toBe(R(18450));
    expect(screen.queryByRole("checkbox")).toBeNull();
    await screen.unmount();

    const reviewing = held();
    await open(shopServer(), { readSlip: reviewing.readSlip });
    await readFrom();
    await total("184,50");
    await press("Review");
    await reviewing.land({ kind: "total", minor: 21999 });
    await press("Back");
    expect(box()).toBe(R(18450));
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  test("a read that lands after the form closed changes nothing and sends nothing", async () => {
    const server = shopServer();
    const { readSlip, land } = held();
    const { props } = await open(server, { readSlip });
    await readFrom();
    await screen.unmount();
    await land({ kind: "total", minor: 21999 });
    expect(server.checkouts()).toHaveLength(0);
    expect(props.onDone).not.toHaveBeenCalled();
  });

  test("offline once open: the slip still reads on the phone, and the shop waits for a connection", async () => {
    const server = shopServer();
    const { rerender } = await open(server, { readSlip: reader() });
    await screen.findByText("2 ticked items");
    await rerender({ connected: false });
    await readFrom();
    await waitFor(() => expect(box()).toBe(R(21999)));
    await fireEvent.press(checked());
    await press("Review");
    await press(record);
    expect(await screen.findByText(MESSAGES.offline)).toBeTruthy();
    expect(server.checkouts()).toHaveLength(0);
  });

  test("reading asks Kitty for nothing: only the form's own reads go", async () => {
    const server = shopServer();
    await open(server, { readSlip: reader() });
    await readFrom();
    await waitFor(() => expect(box()).toBe(R(21999)));
    expect(server.calls.map((c) => c.method)).toEqual(["GET", "GET", "GET"]);
  });

  test("without a reader: no slip to read, the total typed as before", async () => {
    await open(shopServer());
    await screen.findByText("2 ticked items");
    expect(screen.queryByRole("button", { name: "Read the slip" })).toBeNull();
  });
});

describe("confirming", () => {
  test("the review shows the exact amount, items and destination; one checkout goes only once it's confirmed", async () => {
    const server = shopServer();
    const { props, submitter } = await open(server);
    await reviewed();
    expect(await screen.findByText(R(18450))).toBeTruthy();
    expect(screen.getByText("Milk × 2, Eggs")).toBeTruthy();
    expect(screen.getByText("Split equally between you and Bob")).toBeTruthy();
    expect(screen.getByText("You paid. Everyone else owes you an equal share.")).toBeTruthy();
    expect(screen.getByText("1 unticked item stays on the list.")).toBeTruthy();
    // Labels are matched with whitespace normalized, so the amount's no-break space reads as a plain one.
    expect(
      screen.getByLabelText("Check before recording: R 184,50 for Milk × 2, Eggs. Split equally between you and Bob. "
        + `${UNCOUNTED} You paid. Everyone else owes you an equal share. 1 unticked item stays on the list.`),
    ).toBeTruthy();
    expect(screen.getByText(UNCOUNTED)).toBeTruthy();
    expect(server.checkouts()).toHaveLength(0);

    await press(record);
    await waitFor(() => expect(props.onDone).toHaveBeenCalledTimes(1));
    const [call] = server.checkouts();
    expect(call!.body).toEqual({
      id: expect.any(String), version: 7, mode: "split", amountMinor: 18450, date: TODAY, tickedIds: [MILK, EGGS],
      weights: { [ME]: 1, [BOB]: 1 }, potId: null, budgetId: null, note: null,
    });
    expect(call!.headers.get("Idempotency-Key")).toBe(call!.body.id);
    const [detail, shop] = jest.mocked(props.onDone).mock.calls[0]!;
    expect(detail.version).toBe(8);
    expect(detail.items!.map((i) => i.id)).toEqual([BREAD]);
    expect(shop.amountText).toBe(R(18450));
    expect(submitter.pending).toBeNull();
  });

  test("read out as one with all it shows: what stays on the list only when something does, and the amount never cut", async () => {
    const server = shopServer();
    server.state.items = server.state.items.map((i) => ({ ...i, ticked: true }));
    await open(server);
    await screen.findByText("3 ticked items");
    await total("184,50");
    await press("Review");
    expect(
      screen.getByLabelText(plain(`Check before recording: ${R(18450)} for Milk × 2, Eggs, Bread. Split equally between you and Bob. `
        + `${UNCOUNTED} You paid. Everyone else owes you an equal share.`)),
    ).toBeTruthy();
    expect(screen.queryByText(/unticked/)).toBeNull();
    const amount = screen.getByText(R(18450));
    expect([amount.props.numberOfLines, amount.props.maxFontSizeMultiplier, amount.props.adjustsFontSizeToFit]).toEqual([undefined, undefined, undefined]);
    expect(server.checkouts()).toHaveLength(0);
  });

  test("back from the review keeps what was typed, and nothing is sent", async () => {
    const server = shopServer();
    await open(server);
    await reviewed("184,50", "From Food kitty");
    expect(await screen.findByText("Paid from the pot. Nobody owes anything.")).toBeTruthy();
    await press("Back");
    expect(screen.getByRole("radio", { name: "From Food kitty" })).toBeSelected();
    expect(screen.getByLabelText("Total paid").props.value).toBe(R(18450));
    expect(server.checkouts()).toHaveLength(0);
  });

  test("a second tap while it's out sends nothing more", async () => {
    const server = shopServer();
    let release!: () => void;
    server.state.hold = new Promise<void>((r) => (release = r));
    const { props } = await open(server);
    await reviewed();
    await press(record);
    await waitFor(() => expect(server.checkouts()).toHaveLength(1));
    expect(button(record)).toBeBusy();
    await press(record);
    await act(async () => release());
    await waitFor(() => expect(props.onDone).toHaveBeenCalledTimes(1));
    expect(server.checkouts()).toHaveLength(1);
    expect(server.state.applied).toHaveLength(1);
  });

  test("not sent offline, with ticks waiting, or against a list that moved on", async () => {
    const server = shopServer();
    const { rerender, props } = await open(server, { connected: false });
    await reviewed();
    await press(record);
    expect(await screen.findByText(MESSAGES.offline)).toBeTruthy();

    await rerender({ connected: true, waitingTicks: 1 });
    await press(record);
    expect(await screen.findByText(MESSAGES.waiting)).toBeTruthy();

    await rerender({ connected: true, waitingTicks: 0, shownVersion: 8 });
    await press(record);
    expect(await screen.findByText(MESSAGES.stale)).toBeTruthy();
    await waitFor(() => expect(server.reads(`${plansPath}/${P}`)).toBe(2)); // read again to confirm afresh
    expect(await screen.findByRole("button", { name: "Review" })).toBeTruthy();
    expect(server.checkouts()).toHaveLength(0);
    expect(props.onDone).not.toHaveBeenCalled();
  });
});

describe("answers", () => {
  test("no reply: kept as it was, and sent again only as it was", async () => {
    const server = shopServer();
    server.state.drop = "before";
    const { props, submitter } = await open(server);
    await reviewed();
    await press(record);
    expect(await screen.findByText(MESSAGES.uncertain)).toBeTruthy();
    expect(submitter.pending).not.toBeNull();
    expect(screen.queryByRole("button", { name: record })).toBeNull();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(props.onDone).not.toHaveBeenCalled();

    await press(again);
    await waitFor(() => expect(props.onDone).toHaveBeenCalledTimes(1));
    const [first, second] = server.checkouts();
    expect(second!.body).toEqual(first!.body);
    expect(second!.headers.get("Idempotency-Key")).toBe(first!.headers.get("Idempotency-Key"));
    expect(server.state.applied).toHaveLength(1);
    expect(submitter.pending).toBeNull();
  });

  test("a shop that landed without a reply outlives the form: opened again it offers only the same shop, recorded once", async () => {
    const server = shopServer();
    server.state.drop = "after";
    const first = await open(server);
    await reviewed();
    await press(record);
    expect(await screen.findByText(MESSAGES.uncertain)).toBeTruthy();
    await press("Close");
    expect(first.props.onClose).toHaveBeenCalledTimes(1);
    await screen.unmount();

    const { props } = await open(server, { submitter: first.submitter, shownVersion: 8 });
    expect(screen.getByText(R(18450))).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
    await press(again);
    await waitFor(() => expect(props.onDone).toHaveBeenCalledTimes(1));
    expect(jest.mocked(props.onDone).mock.calls[0]![0].version).toBe(8);
    expect(new Set(server.checkouts().map((c) => c.headers.get("Idempotency-Key"))).size).toBe(1);
    expect(server.state.applied).toHaveLength(1);
  });

  test("still running: try again in a moment, the same shop", async () => {
    const server = shopServer();
    server.state.answer = { status: 409, body: { code: "request_in_progress" } };
    const { submitter } = await open(server);
    await reviewed();
    await press(record);
    expect(await screen.findByText(MESSAGES.busy)).toBeTruthy();
    expect(submitter.pending).not.toBeNull();
    expect(button(again)).toBeTruthy();
  });

  test("the list changed on the ledger first: told, read again, nothing kept", async () => {
    const server = shopServer();
    const { submitter, props } = await open(server);
    await reviewed();
    server.state.version = 8; // someone else's change
    await press(record);
    expect(await screen.findByText(MESSAGES.stale)).toBeTruthy();
    await waitFor(() => expect(server.reads(`${plansPath}/${P}`)).toBe(2));
    expect(await screen.findByRole("button", { name: "Review" })).toBeTruthy();
    expect(submitter.pending).toBeNull();
    expect(server.state.applied).toHaveLength(0);
    expect(props.onDone).not.toHaveBeenCalled();
  });

  test("removed from the group meanwhile: gone, nothing kept", async () => {
    const server = shopServer();
    const { submitter, props } = await open(server);
    await reviewed();
    server.state.member = false;
    await press(record);
    await waitFor(() => expect(props.onGone).toHaveBeenCalledTimes(1));
    expect(submitter.pending).toBeNull();
    expect(props.onDone).not.toHaveBeenCalled();
  });

  test("a budget picked before the list changed and since closed is never dropped unseen: the shopper chooses again", async () => {
    const server = shopServer();
    server.state.budgets = budgets();
    const { props, rerender } = await open(server);
    await screen.findByText("2 ticked items");
    await total("184,50");
    await fireEvent.press(screen.getByRole("radio", { name: "Groceries" }));
    await press("Review");
    server.state.version = 8; // someone else's change, and every budget closed
    server.state.budgets = [];
    await press(record);
    expect(await screen.findByText(MESSAGES.stale)).toBeTruthy();
    await waitFor(() => expect(server.reads(`${plansPath}/${P}`)).toBe(2));
    await rerender({ shownVersion: 8 });
    expect(await screen.findByRole("button", { name: "Review" })).toBeTruthy();
    expect(screen.queryByRole("radio", { name: "Groceries" })).toBeNull();
    expect(screen.getByRole("radio", { name: "No budget" })).not.toBeSelected();
    await press("Review");
    expect(await screen.findByText(MESSAGES.budget)).toBeTruthy();
    expect(screen.queryByRole("button", { name: record })).toBeNull();

    await fireEvent.press(screen.getByRole("radio", { name: "No budget" }));
    await press("Review");
    await press(record);
    await waitFor(() => expect(props.onDone).toHaveBeenCalledTimes(1));
    expect(server.checkouts()).toHaveLength(2);
    expect(server.checkouts()[1]!.body).toMatchObject({ version: 8, budgetId: null });
  });

  test("refused: the ledger's reason, back to the form, nothing kept", async () => {
    const server = shopServer();
    const reason = "Only the pot's holder can pay from it, up to what it holds.";
    server.state.answer = { status: 400, body: { status: 400, code: "validation_failed", detail: reason } };
    const { submitter } = await open(server);
    await reviewed("100", "From Food kitty");
    await press(record);
    expect(await screen.findByText(reason)).toBeTruthy();
    expect(button("Review")).toBeTruthy();
    expect(server.checkouts()[0]!.body).toMatchObject({ mode: "pot", potId: POT, weights: null, amountMinor: 10000 });
    expect(submitter.pending).toBeNull();
  });
});

describe("a budget", () => {
  test("offers the group's open budgets covering the shop's date, none picked until the shopper picks one", async () => {
    const server = shopServer();
    server.state.budgets = budgets();
    await open(server);
    await screen.findByText("2 ticked items");
    expect(screen.getByRole("radio", { name: "No budget" })).toBeSelected();
    expect(screen.getByRole("radio", { name: "Groceries" })).not.toBeSelected();
    expect(screen.getByRole("radio", { name: "Cape trip" })).not.toBeSelected();
    expect(screen.queryByRole("radio", { name: "Old food" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "Shut food" })).toBeNull();
    await total("184,50");
    await press("Review");
    expect(await screen.findByRole("button", { name: record })).toBeTruthy();
    expect(screen.queryByText(/^Budget:/)).toBeNull();
    await press(record);
    await waitFor(() => expect(server.checkouts()).toHaveLength(1));
    expect(server.checkouts()[0]!.body.budgetId).toBeNull();
  });

  test("says where the shop counts: by the list's category with none picked, the picked budget alone and as its category otherwise", async () => {
    const server = shopServer();
    server.state.budgets = budgets();
    await open(server);
    await screen.findByText("2 ticked items");
    const byCategory = "No budget chosen: it's Groceries spending, so Groceries, this month's Groceries budget, counts it.";
    expect(screen.getByText(byCategory)).toBeTruthy();
    // An until budget counts only what's counted against it, filed under its own category, never the list's.
    await fireEvent.press(screen.getByRole("radio", { name: "Cape trip" }));
    expect(screen.getByText("Counts against Cape trip only, as Transport spending.")).toBeTruthy();
    expect(screen.queryByText(byCategory)).toBeNull();
    await total("184,50");
    await press("Review");
    expect(await screen.findByText("Counts against Cape trip only, as Transport spending.")).toBeTruthy();
    await press(record);
    await waitFor(() => expect(server.checkouts()).toHaveLength(1));
    // The tag is the budget's ID alone: the ledger files it under that budget's category.
    expect(server.checkouts()[0]!.body).toMatchObject({ budgetId: TRIP });
    expect(server.checkouts()[0]!.body).not.toHaveProperty("category");
  });

  test("no budgets covering the date: nothing to pick", async () => {
    await open(shopServer());
    await screen.findByText("2 ticked items");
    expect(screen.queryByRole("radio", { name: "No budget" })).toBeNull();
  });

  test("the one picked is on the confirmation, read out by title, and goes in the one checkout", async () => {
    const server = shopServer();
    server.state.budgets = budgets();
    const { props } = await open(server);
    await screen.findByText("2 ticked items");
    await total("184,50");
    await fireEvent.press(screen.getByRole("radio", { name: "Groceries" }));
    expect(screen.getByRole("radio", { name: "Groceries" })).toBeSelected();
    await press("Review");
    expect(await screen.findByText("Budget: Groceries")).toBeTruthy();
    expect(
      screen.getByLabelText(plain(`Check before recording: ${R(18450)} for Milk × 2, Eggs. Split equally between you and Bob. Budget: Groceries. `
        + "Counts against Groceries only, as Groceries spending. You paid. Everyone else owes you an equal share. 1 unticked item stays on the list.")),
    ).toBeTruthy();
    expect(server.checkouts()).toHaveLength(0);

    await press(record);
    await waitFor(() => expect(props.onDone).toHaveBeenCalledTimes(1));
    expect(server.checkouts()).toHaveLength(1);
    expect(server.checkouts()[0]!.body).toEqual({
      id: expect.any(String), version: 7, mode: "split", amountMinor: 18450, date: TODAY, tickedIds: [MILK, EGGS],
      weights: { [ME]: 1, [BOB]: 1 }, potId: null, budgetId: FOOD, note: null,
    });
    expect(jest.mocked(props.onDone).mock.calls[0]![1].budget).toBe("Groceries");
  });

  test("from a pot too, still owing nobody", async () => {
    const server = shopServer();
    server.state.budgets = budgets();
    await open(server);
    await screen.findByText("2 ticked items");
    await total("100");
    await fireEvent.press(screen.getByRole("radio", { name: "From Food kitty" }));
    await fireEvent.press(screen.getByRole("radio", { name: "Cape trip" }));
    await press("Review");
    expect(await screen.findByText("Budget: Cape trip")).toBeTruthy();
    expect(screen.getByText("Paid from the pot. Nobody owes anything.")).toBeTruthy();
    await press(record);
    await waitFor(() => expect(server.checkouts()).toHaveLength(1));
    expect(server.checkouts()[0]!.body).toMatchObject({ mode: "pot", potId: POT, weights: null, budgetId: TRIP, amountMinor: 10000 });
  });

  test("a lost reply: the same shop, budget and all, is all that can go again", async () => {
    const server = shopServer();
    server.state.budgets = budgets();
    server.state.drop = "before";
    const { props } = await open(server);
    await screen.findByText("2 ticked items");
    await total("184,50");
    await fireEvent.press(screen.getByRole("radio", { name: "Cape trip" }));
    await press("Review");
    await press(record);
    expect(await screen.findByText(MESSAGES.uncertain)).toBeTruthy();
    expect(screen.getByText("Budget: Cape trip")).toBeTruthy();
    await press(again);
    await waitFor(() => expect(props.onDone).toHaveBeenCalledTimes(1));
    const [first, second] = server.checkouts();
    expect(first!.body.budgetId).toBe(TRIP);
    expect(second!.body).toEqual(first!.body);
    expect(server.state.applied).toHaveLength(1);
  });
});

describe("a household's split", () => {
  test("a share box per member, 1 each to start, with each person's exact amount shown as the shares change", async () => {
    const server = shopServer("household");
    const { props } = await open(server);
    await screen.findByText("2 ticked items");
    expect(screen.getByRole("radio", { name: "Split by shares" })).toBeSelected();
    expect(screen.getByLabelText("Shares for you").props.value).toBe("1");
    expect(screen.getByLabelText("Shares for Bob").props.value).toBe("1");
    await total("100,01");
    // The leftover cent goes where the ledger puts it: first in member order.
    expect(await screen.findByText(plain(`You: ${R(5001)} · 1 share`))).toBeTruthy();
    expect(screen.getByText(plain(`Bob: ${R(5000)} · 1 share`))).toBeTruthy();

    await fireEvent.changeText(screen.getByLabelText("Shares for you"), "2");
    expect(await screen.findByText(plain(`You: ${R(6668)} · 2 shares`))).toBeTruthy();
    expect(screen.getByText(plain(`Bob: ${R(3333)} · 1 share`))).toBeTruthy();
    expect(screen.getByLabelText(plain(`Each person's part: You: ${R(6668)} · 2 shares. Bob: ${R(3333)} · 1 share.`))).toBeTruthy();

    await press("Review");
    expect(await screen.findByText("Split by shares between you and Bob")).toBeTruthy();
    expect(screen.getByText(plain(`You: ${R(6668)} · 2 shares`))).toBeTruthy();
    expect(screen.getByText("You paid. Everyone else owes you their share.")).toBeTruthy();
    expect(
      screen.getByLabelText(plain(`Check before recording: ${R(10001)} for Milk × 2, Eggs. Split by shares between you and Bob. `
        + `You: ${R(6668)} · 2 shares. Bob: ${R(3333)} · 1 share. ${UNCOUNTED} You paid. Everyone else owes you their share. 1 unticked item stays on the list.`)),
    ).toBeTruthy();
    expect(server.checkouts()).toHaveLength(0);

    await press(record);
    await waitFor(() => expect(props.onDone).toHaveBeenCalledTimes(1));
    expect(server.checkouts()[0]!.body).toEqual({
      id: expect.any(String), version: 7, mode: "split", amountMinor: 10001, date: TODAY, tickedIds: [MILK, EGGS],
      weights: { [ME]: 2, [BOB]: 1 }, potId: null, budgetId: null, note: null,
    });
  });

  test("a share that isn't a whole number from 1 is refused before any review", async () => {
    const server = shopServer("household");
    await open(server);
    await screen.findByText("2 ticked items");
    await total("100");
    await fireEvent.changeText(screen.getByLabelText("Shares for Bob"), "0");
    expect(screen.queryByText(/^You: /)).toBeNull();
    await press("Review");
    expect(await screen.findByText(MESSAGES.shares)).toBeTruthy();
    expect(screen.queryByRole("button", { name: record })).toBeNull();
    expect(server.checkouts()).toHaveLength(0);
  });

  test("with a budget as well: both on the confirmation and in the checkout", async () => {
    const server = shopServer("household");
    server.state.budgets = budgets();
    await open(server);
    await screen.findByText("2 ticked items");
    await total("90");
    await fireEvent.changeText(screen.getByLabelText("Shares for Bob"), "2");
    await fireEvent.press(screen.getByRole("radio", { name: "Groceries" }));
    await press("Review");
    expect(await screen.findByText("Budget: Groceries")).toBeTruthy();
    expect(screen.getByText(plain(`Bob: ${R(6000)} · 2 shares`))).toBeTruthy();
    await press(record);
    await waitFor(() => expect(server.checkouts()).toHaveLength(1));
    expect(server.checkouts()[0]!.body).toMatchObject({ mode: "split", weights: { [ME]: 1, [BOB]: 2 }, budgetId: FOOD, amountMinor: 9000 });
  });

  test("a casual group stays equal, with no shares to set", async () => {
    await open(shopServer());
    await screen.findByText("2 ticked items");
    expect(screen.queryByLabelText("Shares for you")).toBeNull();
    expect(screen.getByText("Split equally between everyone in the group, as usual.")).toBeTruthy();
  });
});

describe("the confirmation on any phone and at any text size", () => {
  const usual = { window: Dimensions.get("window"), screen: Dimensions.get("screen") };
  /** The phone `width` points across with its text at `fontScale` (1 is 100%), as when it's turned or its settings change. */
  const phone = (width: number, fontScale: number) =>
    act(async () => Dimensions.set({ window: { ...usual.window, width, fontScale }, screen: { ...usual.screen, width, fontScale } }));
  afterEach(() => act(async () => Dimensions.set(usual)));
  const INSET = 33; // the list screen's padding and the card's border and padding, each side
  const BUTTON = 17; // a button's border and padding inside the card, each side
  const WIDTHS = [320, 360, 393, 430];
  const SCALES = [1, 1.6, 2];
  const LONG = "Bartholomew Fitzgerald-Montgomery the Third of Upper Walmer";
  /** The ledger's largest amount (SplitCalculator.MaxTotalMinor): R 100 000 000,00, the widest figure it can hand over. */
  const MAX = 10_000_000_000;

  type Host = { type?: unknown; props: Record<string, unknown>; children?: (Host | string)[] | null };
  type Line = { text: string; size: number; props: Record<string, unknown> };
  /** Every run of text under `node` as it's set: its words, its size, and how it's kept to fit. */
  function lines(node: unknown, out: Line[] = []): Line[] {
    const host = node as Host;
    const kids = host.children ?? [];
    if (host.type === "Text" && kids.every((k) => typeof k === "string")) {
      out.push({ text: kids.join(""), size: (StyleSheet.flatten(host.props.style as never) as { fontSize?: number } | undefined)?.fontSize ?? 14, props: host.props });
      return out;
    }
    for (const k of kids) if (typeof k !== "string") lines(k, out);
    return out;
  }
  const kept = (props: Record<string, unknown>) => props.numberOfLines === 1 && props.adjustsFontSizeToFit === true;
  /**
   * Every line under `node` that would split a figure or a word at `scale` in `room` points: its widest stretch too wide,
   * neither kept whole on one line nor grown only as far as it fits.
   */
  const split = (node: unknown, scale: number, room: number) =>
    lines(node).filter(({ text, size, props }) => {
      const widest = unbroken(text, size);
      if (widest * scale <= room || kept(props)) return false;
      const most = props.maxFontSizeMultiplier as number | undefined;
      return !(most !== undefined && most < scale && widest * most <= room + 0.01);
    }).map((l) => l.text);
  const review = () => screen.getByLabelText(/^Check before recording: /);
  /** What the review shows, line by line, with whitespace as the queries normalize it. */
  const shown = () => lines(review()).map((l) => plain(l.text));
  /** Record, named with the exact total whatever its title says. */
  const recordButton = () => {
    const button = screen.getByRole("button", { name: record });
    expect(button.props.accessibilityLabel).toBe(`Record the shop: ${R(MAX)}`);
    return button;
  };
  const title = () => lines(recordButton())[0]!.text;
  const layout = (width: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width, height: 24 } } });

  test("the largest total, a long name and items, a budget: 320-430 points at 100%, 160% and 200%, each figure whole on its label's line, nothing missing, read out as shown, Record and Back in reach", async () => {
    const server = shopServer("household");
    server.state.bob = LONG;
    server.state.budgets = budgets();
    server.state.items[0] = { ...server.state.items[0]!, text: "Organic full-cream milk from the farmers' market", quantity: 12 };
    await phone(393, 1);
    await open(server);
    await screen.findByText("2 ticked items");
    await total("100000000");
    await fireEvent.press(screen.getByRole("radio", { name: "Groceries" }));
    // While the shares are set: each person's part and what stays on the list kept whole on a narrow phone at 200% too.
    await phone(320, 2);
    const part = screen.getByLabelText(/^Each person's part: /);
    expect(lines(part).map((l) => plain(l.text))).toEqual([plain(`You: ${R(MAX / 2)} · 1 share`), plain(`${LONG}: ${R(MAX / 2)} · 1 share`)]);
    expect(split(part, 2, 320 - 2 * INSET)).toEqual([]);
    expect(split(screen.getByText("Unticked items stay on the list."), 2, 320 - 2 * INSET)).toEqual([]);
    await phone(393, 1);
    await press("Review");

    const said = review().props.accessibilityLabel as string;
    const first = shown();
    // Every figure and label exactly as the model words them, the unticked item too, and nothing shown that isn't read out.
    expect(first).toEqual([
      "Check before recording",
      plain(R(MAX)),
      "Organic full-cream milk from the farmers' market × 12, Eggs",
      `Split by shares between you and ${LONG}`,
      plain(`You: ${R(MAX / 2)} · 1 share`),
      plain(`${LONG}: ${R(MAX / 2)} · 1 share`),
      "Budget: Groceries",
      "Counts against Groceries only, as Groceries spending.",
      "You paid. Everyone else owes you their share.",
      "1 unticked item stays on the list.",
    ]);
    for (const text of first) expect(plain(said)).toContain(text);

    for (const width of WIDTHS) {
      for (const scale of SCALES) {
        await phone(width, scale);
        const card = width - 2 * INSET;
        expect({ width, scale, split: split(review(), scale, card) }).toEqual({ width, scale, split: [] });
        expect(review().props.accessibilityLabel).toBe(said);
        expect(shown()).toEqual(first);
        // The figure in Record's title only while it fits whole there; its spoken name always says it.
        expect(split(recordButton(), scale, card - 2 * BUTTON)).toEqual([]);
        expect([`Record ${R(MAX)}`, "Record"]).toContain(title());
        expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
      }
    }
    // As designed at 100%: the total at full size, and in Record's title.
    await phone(430, 1);
    expect([within(review()).getByText(plain(R(MAX))).props.numberOfLines, within(review()).getByText(plain(R(MAX))).props.maxFontSizeMultiplier]).toEqual([undefined, undefined]);
    expect(title()).toBe(`Record ${R(MAX)}`);
    // Too wide whole at 200% on a narrow phone: the total kept on one line, smaller; Record says just that.
    await phone(320, 2);
    expect(kept(within(review()).getByText(plain(R(MAX))).props)).toBe(true);
    expect(title()).toBe("Record");

    // Once measured, the card's own width decides, as on a tablet or in a resized window.
    await fireEvent(screen.getByRole("header", { name: "Done shopping" }), "layout", layout(700));
    expect(within(review()).getByText(plain(R(MAX))).props.numberOfLines).toBeUndefined();
    expect(title()).toBe(`Record ${R(MAX)}`);
    await fireEvent(screen.getByRole("header", { name: "Done shopping" }), "layout", layout(200));
    expect(split(review(), 2, 200)).toEqual([]);
    expect(kept(within(review()).getByText(plain(R(MAX))).props)).toBe(true);
    expect(review().props.accessibilityLabel).toBe(said);

    await press(record);
    await waitFor(() => expect(server.checkouts()).toHaveLength(1));
    expect(server.checkouts()[0]!.body).toMatchObject({ mode: "split", amountMinor: MAX, weights: { [ME]: 1, [BOB]: 1 }, budgetId: FOOD, tickedIds: [MILK, EGGS] });
  }, 15_000);

  test("no reply, on a 320-point phone at 200%: the same shop stays whole and read out as one, what stays on the list too, with Send it again and Close in reach", async () => {
    const server = shopServer();
    server.state.drop = "before";
    await phone(320, 2);
    const { props } = await open(server);
    await reviewed("100000000");
    const said = review().props.accessibilityLabel as string;
    const first = shown();
    await press(record);
    expect(await screen.findByText(MESSAGES.uncertain)).toBeTruthy();

    expect(review().props.accessibilityLabel).toBe(said);
    expect(plain(said)).toContain("1 unticked item stays on the list.");
    expect(shown()).toEqual(first);
    expect(split(review(), 2, 320 - 2 * INSET)).toEqual([]);
    expect(kept(within(review()).getByText(plain(R(MAX))).props)).toBe(true);
    expect(screen.getByRole("button", { name: again })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();

    await press(again);
    await waitFor(() => expect(props.onDone).toHaveBeenCalledTimes(1));
    expect(server.checkouts().map((c) => c.body.amountMinor)).toEqual([MAX, MAX]);
    expect(server.state.applied).toHaveLength(1);
  });
});
