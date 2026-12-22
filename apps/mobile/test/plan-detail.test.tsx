import type { Schemas } from "@kitty/api-client";
import type { PlanResource } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { Dimensions, StyleSheet } from "react-native";
import { AuthProvider, useAuth } from "../src/auth/AuthProvider";
import { unbroken } from "../src/groups/HouseholdFridge";
import { LedgerProvider } from "../src/ledger";
import { OfflineProvider } from "../src/offline/OfflineProvider";
import { PlanDetail } from "../src/plans/PlanDetail";
import { CLAIM_MESSAGES } from "../src/plans/billClaims";
import { FINALISE_MESSAGES } from "../src/plans/billFinalise";
import { BILL_PAYMENT_MESSAGES } from "../src/plans/billPaymentModel";
import { LINK_MESSAGES } from "../src/plans/linkedPurchaseModel";
import { dayText, MESSAGES } from "../src/plans/planActions";
import { createPlanReactions } from "../src/plans/planFeed";
import { MANAGE_MESSAGES } from "../src/plans/planManagementModel";
import { CORRECTION_MESSAGES, CORRECTION_NAME } from "../src/plans/potCorrectionModel";
import { POT_PEOPLE_MESSAGES } from "../src/plans/potPeopleModel";
import { RETURN_MESSAGES } from "../src/plans/potReturnModel";
import { fakeLedger, json, type Handler } from "./support/fake-ledger";
import { fakeAuthClient, memoryStore } from "./support/render-app";
import { fakeAccessToken } from "./support/token";

jest.mock("@microsoft/signalr", () => require("./support/fake-signalr"));

const hub = jest.requireMock("@microsoft/signalr") as typeof import("./support/fake-signalr");
const network = jest.requireMock("expo-network");
let networkListeners: ((s: { isConnected: boolean; isInternetReachable: boolean }) => void)[] = [];

/** Where the details screen reports confirmed saves, in place of the app's one queue. */
const queue = createPlanReactions({ money: { format: formatMoney } });
const hidden = { includeHiddenElements: true };

beforeEach(() => {
  hub.connections.splice(0);
  networkListeners = [];
  network.addNetworkStateListener.mockImplementation((cb: (typeof networkListeners)[number]) => {
    networkListeners.push(cb);
    return { remove: () => void (networkListeners = networkListeners.filter((l) => l !== cb)) };
  });
  while (queue.take("alice"));
});
afterEach(() => {
  network.getNetworkStateAsync.mockResolvedValue({ isConnected: true, isInternetReachable: true });
  network.addNetworkStateListener.mockImplementation(() => ({ remove: () => {} }));
});

const G = "11111111-1111-4111-8111-111111111111";
const OTHER = "11111111-1111-4111-8111-111111111112";
const POT = "22222222-2222-4222-8222-222222222221";
const BILL = "22222222-2222-4222-8222-222222222222";
const BUDGET = "22222222-2222-4222-8222-222222222223";
const ME = "33333333-3333-4333-8333-333333333333";
const BOB = "33333333-3333-4333-8333-333333333334";
const CAT = "33333333-3333-4333-8333-333333333335";
const R = (minor: number) => formatMoney(minor, "ZAR");
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const pot = (over: Partial<PlanResource> = {}): PlanResource => ({
  id: POT, kind: "pot", title: "Cape Town trip", category: "travel", targetMinor: 1200000, usedMinor: 720000, remainingMinor: 480000, dueOn: null,
  monthly: false, estimated: false, claimedBy: null, holderId: null, closed: false, custody: "members", pledgedMinor: 0, askPerMemberMinor: null,
  askLeftMinor: null, budgetPeriod: null, budgetEndsOn: null, itemCount: null, itemsLeft: null, ...over,
});
const bill = (over: Partial<PlanResource> = {}) => pot({ id: BILL, kind: "bill", title: "Electricity", category: "utilities", targetMinor: 124000,
  usedMinor: 0, remainingMinor: 124000, dueOn: "2099-12-24", custody: null, ...over });
const budget = (over: Partial<PlanResource> = {}) => pot({ id: BUDGET, kind: "budget", title: "Groceries", category: "groceries", targetMinor: 300000,
  usedMinor: 210000, remainingMinor: 90000, dueOn: "2026-12-01", custody: null, budgetPeriod: "monthly", ...over });
let events = 0;
const event = (over: Record<string, unknown> = {}) => ({
  id: `55555555-5555-4555-8555-${String(++events).padStart(12, "0")}`, itemId: POT, action: "contribute", actorId: ME, amountMinor: 1000,
  date: "2026-12-05", sourceId: null, reversed: false, note: "", memberId: null, listItemId: null, ...over,
});
const member = (id: string, displayName: string) => ({ id, displayName, userId: id, isPlaceholder: false, paymentDetails: null });

type Expense = Schemas["ExpenseDto"];
/** Expenses each readable on its own (GET /groups/{groupId}/expenses/{expenseId}). */
const PURCHASES = ["44444444-4444-4444-8444-444444444441", "44444444-4444-4444-8444-444444444442", "44444444-4444-4444-8444-444444444443"] as const;
const [E1, E2, E3] = PURCHASES;
/** One of the group's expenses: R 500,00 Alice paid on 3 Dec 2026, split with Bob. */
const expense = (over: Partial<Expense> = {}): Expense => ({
  id: E1, description: "Eskom prepaid", category: "utilities", currency: "ZAR", amountMinor: 50000, occurredOn: "2026-12-03",
  payers: [{ memberId: ME, amountMinor: 50000 }], split: { method: "equal", participants: [] } as unknown as Expense["split"],
  shares: [{ memberId: ME, amountMinor: 25000 }, { memberId: BOB, amountMinor: 25000 }], version: 3, createdBy: ME,
  createdAt: "2026-12-03T10:00:00Z", updatedAt: "2026-12-03T10:00:00Z", fxRate: null, fxRateDate: null, fxRateSource: null, convertedAmountMinor: null,
  planId: null, ...over,
});

type Reply = { status: number; body: unknown };

/**
 * One plan on the ledger, in a group of Alice (the caller) and Bob. Writes apply as the ledger's do: an Idempotency-Key
 * replays its stored answer (422 with another body) and a stale version is 409 plan_changed. `down` drops every request,
 * `member` false is a removed member's 404, `loseNextRequest` drops the next write before it lands, `loseNextReply` lands
 * it and drops its reply, `refuseNext` answers the next write so, `hold` keeps reads waiting, `holdWrites` writes, and
 * `gets` scripts the next reads' answers. `answered` goes up as the app reads a write's reply. `members` is the group as
 * the next group read lists it.
 */
function planServer(start: PlanResource, { kind = "standard", missingRates = 0 } = {}) {
  const state = {
    version: 7,
    plan: { ...start },
    members: [member(ME, "Alice"), member(BOB, "Bob")],
    activity: [] as Record<string, unknown>[],
    down: false,
    member: true,
    loseNextRequest: false,
    loseNextReply: false,
    refuseNext: null as Reply | null,
    hold: null as Promise<void> | null,
    holdWrites: null as Promise<void> | null,
    gets: [] as (() => Promise<Response>)[],
    answered: 0,
    /** The group's expenses, newest first, as GET /groups/{groupId}/expenses pages them. */
    expenses: [] as Expense[],
    /** Expenses a standing plan entry already counts, this plan's or any other's. */
    linked: new Set<string>(),
  };
  const base = `/groups/${G}/plans/${start.id}`;
  const detail = () => ({
    version: state.version, currency: "ZAR", month: "2026-12", meId: ME, missingRates, activity: state.activity.map((e) => ({ ...e })),
    plan: { ...state.plan }, items: null,
  });
  const reach = () => {
    if (state.down) throw new TypeError("Network request failed");
    return state.member ? null : json(404, { code: "not_found" });
  };
  const answered = (res: Response) => {
    for (const read of ["json", "text"] as const) {
      const body = res[read].bind(res);
      Object.assign(res, { [read]: () => body().finally(() => void (state.answered += 1)) });
    }
    return res;
  };
  const stored = new Map<string, { request: string; reply: Reply }>();
  const write = (action: string, apply: (amountMinor: number, body: Record<string, unknown>) => void, refuse?: (body: Record<string, unknown>) => Reply | null,
    entry: (body: Record<string, unknown>) => Record<string, unknown> = () => ({})): Handler => async (req) => {
    await state.holdWrites;
    const refused = reach();
    if (refused) return refused;
    if (state.loseNextRequest) {
      state.loseNextRequest = false;
      throw new TypeError("Network request failed");
    }
    const text = await req.text();
    const key = req.headers.get("Idempotency-Key") ?? "";
    const seen = stored.get(key);
    let reply: Reply;
    if (seen) reply = seen.request === text ? seen.reply : { status: 422, body: { code: "idempotency_key_reused" } };
    else {
      const body = JSON.parse(text);
      if (state.refuseNext) {
        reply = state.refuseNext;
        state.refuseNext = null;
      } else if (body.version !== state.version) reply = { status: 409, body: { code: "plan_changed" } };
      else if (refuse?.(body)) reply = refuse(body)!;
      else {
        apply(body.amountMinor, body);
        state.activity.unshift(event({ id: body.id, itemId: start.id, action, amountMinor: body.amountMinor, date: body.date ?? null, ...entry(body) }));
        state.version += 1;
        reply = { status: 200, body: detail() };
      }
      stored.set(key, { request: text, reply });
    }
    if (state.loseNextReply) {
      state.loseNextReply = false;
      throw new TypeError("Network request failed");
    }
    return answered(json(reply.status, reply.body));
  };
  const spend = (n: number) => {
    state.plan.usedMinor += n;
    if (state.plan.remainingMinor !== null) state.plan.remainingMinor -= n;
  };
  /** Money out that puts it back to go: a refund, a withdrawal, or spending from a pot each person keeps. */
  const out = (n: number) => spend(-n);
  /** PlanWriter.HeldBy and Credited, from the entries as they stand. */
  const sum = (match: (e: Record<string, unknown>) => boolean) =>
    state.activity.filter((e) => !e.reversed && e.itemId === start.id && match(e)).reduce((t, e) => t + (e.amountMinor as number), 0);
  const heldBy = (id: string) => sum((e) => e.actorId === id && e.action === "contribute") - sum((e) => e.actorId === id && (e.action === "withdraw" || e.action === "spend"));
  const credited = (id: unknown) => sum((e) => e.actorId === id && e.action === "deposit") - sum((e) => e.memberId === id && e.action === "refund");
  const bad = (detail: string): Reply => ({ status: 400, body: { title: "validation_failed", code: "validation_failed", detail } });
  /**
   * PlanWriter.LinkAsync, for a body naming an expense: this group's, the same full amount and currency, paid by Alice, counted
   * by nothing yet, and for a spend Alice the only payer with nobody else's share.
   */
  const link = (body: Record<string, unknown>, spend: boolean): Reply | null => {
    if (body.expenseId == null) return null;
    const e = state.expenses.find((x) => x.id === body.expenseId);
    const ok = e !== undefined && e.amountMinor === body.amountMinor && e.currency === "ZAR" && e.payers.some((p) => p.memberId === ME) && !state.linked.has(e.id) &&
      (!spend || (e.payers.length === 1 && e.shares.every((s) => s.memberId === ME || s.amountMinor === 0)));
    return ok ? null : { status: 422, body: { title: "validation_failed", code: "validation_failed", detail: "Link an unallocated purchase you paid, for the same full amount and currency." } };
  };
  const counted = (body: Record<string, unknown>) => {
    if (typeof body.expenseId === "string") state.linked.add(body.expenseId);
  };
  /**
   * PlanWriter.ReverseAsync: only the recorder's own standing entry of an amount, on an open plan, and only when nothing
   * depends on it: a pot each keeps leaves the recorder holding something and everything within the goal; a pot one holder
   * keeps stays within its goal (or the limit), covers what was spent, and leaves the recorder's credit whole.
   */
  const reversal = (body: Record<string, unknown>): Reply | null => {
    const p = state.plan;
    const original = state.activity.find((e) => e.id === body.entryId && e.itemId === start.id && !e.reversed && e.actorId === ME && (e.amountMinor as number) > 0);
    if (!original || p.closed) return bad("Only the recorder can reverse an active payment.");
    original.reversed = true; // as it would be, then put back
    const net = sum((e) => e.action === "deposit") - sum((e) => e.action === "refund");
    const ok = p.custody === "members"
      ? heldBy(ME) >= 0 && sum((e) => e.action === "contribute") - sum((e) => e.action === "withdraw" || e.action === "spend") <= (p.targetMinor ?? 0)
      : net <= (p.targetMinor ?? 10_000_000_000) && credited(ME) >= 0 && net >= sum((e) => e.action === "spend");
    original.reversed = false;
    return ok ? null : bad("Reverse dependent transactions first.");
  };
  /** The month's PlanDto, as POST /planning answers. */
  const board = () => {
    const p = state.plan;
    return {
      version: state.version, currency: "ZAR", month: "2026-12", household: kind === "household", coordinatorId: kind === "household" ? ME : null,
      meId: ME, reminders: false, removedIds: [], missingRates, activity: [],
      items: [{ id: p.id, kind: p.kind, title: p.title, category: p.category, amountMinor: p.targetMinor ?? 0, usedMinor: p.usedMinor,
        remainingMinor: p.remainingMinor ?? 0, dueOn: p.dueOn, monthly: p.monthly, estimated: p.estimated, claimedBy: p.claimedBy, holderId: null, closed: p.closed }],
    };
  };
  /** POST /planning for a claim, release or finalise, by the ledger's rules for Alice (coordinator in a household). */
  const planning: Handler = async (req) => {
    await state.holdWrites;
    const refused = reach();
    if (refused) return refused;
    if (state.loseNextRequest) {
      state.loseNextRequest = false;
      throw new TypeError("Network request failed");
    }
    const text = await req.text();
    const key = req.headers.get("Idempotency-Key") ?? "";
    const seen = stored.get(key);
    let reply: Reply;
    if (seen) reply = seen.request === text ? seen.reply : { status: 422, body: { code: "idempotency_key_reused" } };
    else {
      const body = JSON.parse(text);
      const p = state.plan;
      const bad = (detail: string): Reply => ({ status: 400, body: { title: "validation_failed", code: "validation_failed", detail } });
      if (state.refuseNext) {
        reply = state.refuseNext;
        state.refuseNext = null;
      } else if (body.version !== state.version) reply = { status: 409, body: { code: "plan_changed" } };
      else if (body.itemId !== p.id || p.closed) reply = bad("Choose an item in this group.");
      else if (body.action === "claim" && p.claimedBy !== null) reply = bad("This bill is paid or already claimed.");
      else if (body.action === "release" && p.claimedBy !== ME && !(kind === "household" && p.claimedBy !== null)) {
        reply = bad("Only the owner of this claim or a coordinator can release it.");
      } else if (body.action === "finalise") {
        // PlanWriter: an estimate's total, covering what's paid, from its claimant or a manager (Alice, in a household).
        if (!p.estimated || body.amountMinor <= 0 || body.amountMinor < p.usedMinor || !(p.claimedBy === ME || kind === "household")) {
          reply = bad("Confirm a bill total that covers payments to date.");
        } else {
          Object.assign(p, { targetMinor: body.amountMinor, estimated: false, remainingMinor: body.amountMinor - p.usedMinor });
          p.closed = p.remainingMinor === 0;
          state.activity.unshift(event({ id: body.id, itemId: start.id, action: "finalise", amountMinor: 0, date: "2026-12-21" }));
          state.version += 1;
          reply = { status: 200, body: board() };
        }
      } else if (body.action !== "claim" && body.action !== "release") reply = bad("Unknown planning operation.");
      else {
        p.claimedBy = body.action === "claim" ? ME : null;
        state.activity.unshift(event({ id: body.id, itemId: start.id, action: body.action, amountMinor: 0, date: "2026-12-21" }));
        state.version += 1;
        reply = { status: 200, body: board() };
      }
      stored.set(key, { request: text, reply });
    }
    if (state.loseNextReply) {
      state.loseNextReply = false;
      throw new TypeError("Network request failed");
    }
    return answered(json(reply.status, reply.body));
  };
  const routes: Record<string, Handler> = {
    [`GET ${base}`]: async () => {
      await state.hold;
      return reach() ?? (await state.gets.shift()?.()) ?? json(200, detail());
    },
    [`GET /groups/${G}`]: async () => reach() ?? json(200, {
      id: G, name: "Flat 4", baseCurrency: "ZAR", colour: null, kind, coordinatorMemberId: kind === "household" ? ME : null,
      members: state.members.map((m) => ({ ...m })),
    }),
    [`POST ${base}/contributions`]: write("contribute", spend),
    [`POST ${base}/pledges`]: write("pledge", (n) => void (state.plan.pledgedMinor = n)),
    // As PlanWriter records it: a new expense the payer paid is the entry's source; household money has none. Naming an
    // expense links it instead: a "link" entry whose source is that expense, and no new one.
    [`POST ${base}/payments`]: write("pay", (n, body) => {
      spend(n);
      counted(body);
    }, (body) => link(body, false), (body) => (body.expenseId != null
      ? { action: "link", sourceId: body.expenseId }
      : { sourceId: body.pooled === true ? null : `expense-${body.id as string}` })),
    // The ledger's rule for a pot one holder keeps: only its holder, a new purchase with no expense or one linked, up to
    // what's in it. From a pot each person keeps: anyone's, up to what they hold, which puts it back to go.
    [`POST ${base}/spends`]: write("spend", (n, body) => {
      if (state.plan.custody === "members") out(n);
      else state.plan.usedMinor -= n;
      counted(body);
    }, (body) => {
      const p = state.plan;
      const n = typeof body.amountMinor === "number" ? body.amountMinor : 0;
      const mine = p.custody === "holder" ? p.holderId === ME && n <= p.usedMinor : p.custody === "members" && n <= heldBy(ME);
      const ok = mine && !p.closed && (body.pooled === true ? body.expenseId == null : typeof body.expenseId === "string") && n > 0;
      return ok ? link(body, true) : bad("Only allocate funds you hold.");
    }, (body) => ({ sourceId: body.expenseId ?? null })),
    // The group's expenses, newest first, a page at a time: the cursor is where the next page starts.
    [`GET /groups/${G}/expenses`]: async (req) => {
      const refused = reach();
      if (refused) return refused;
      const query = new URL(req.url).searchParams;
      const limit = Number(query.get("limit") ?? 30);
      const from = Number(query.get("cursor") ?? 0);
      const next = from + limit < state.expenses.length ? String(from + limit) : null;
      return json(200, { items: state.expenses.slice(from, from + limit).map((e) => ({ ...e })), nextCursor: next });
    },
    // One of them, as it is now.
    ...Object.fromEntries(PURCHASES.map((expenseId): [string, Handler] => [`GET /groups/${G}/expenses/${expenseId}`, async () => {
      const refused = reach();
      if (refused) return refused;
      const e = state.expenses.find((x) => x.id === expenseId);
      return e ? json(200, { ...e }) : json(404, { code: "not_found" });
    }])),
    // Only the holder gives back, to whoever it names, up to what they have in and what's in the pot.
    [`POST ${base}/refunds`]: write("refund", out, (body) => {
      const p = state.plan;
      const n = typeof body.amountMinor === "number" ? body.amountMinor : 0;
      const ok = p.custody === "holder" && p.holderId === ME && !p.closed && typeof body.memberId === "string" && n > 0 && n <= p.usedMinor &&
        n <= credited(body.memberId);
      return ok ? null : bad("The collector can refund only available contributor credit.");
    }, (body) => ({ memberId: body.memberId })),
    // Anyone takes out what they hold of a pot each person keeps.
    [`POST ${base}/withdrawals`]: write("withdraw", out, (body) => {
      const p = state.plan;
      const n = typeof body.amountMinor === "number" ? body.amountMinor : 0;
      return p.custody === "members" && !p.closed && n > 0 && n <= heldBy(ME) ? null : bad("Only withdraw funds you hold.");
    }),
    // The entry is flagged reversed, never removed, and the reversal is an entry of its own naming it, with no amount.
    [`POST ${base}/reversals`]: write("reverse", (_, body) => {
      const p = state.plan;
      const original = state.activity.find((e) => e.id === body.entryId)!;
      original.reversed = true;
      const n = original.amountMinor as number;
      if (original.action === "deposit" || original.action === "contribute") out(n);
      else if (original.action === "refund" || p.custody === "members") spend(n);
      else p.usedMinor += n; // a holder's spending back in: the goal and what's to go as they were
      if (p.askPerMemberMinor !== null) p.askLeftMinor = Math.max(0, p.askPerMemberMinor - credited(ME));
    }, reversal, (body) => ({ amountMinor: 0, sourceId: body.entryId })),
    [`POST /groups/${G}/planning`]: planning,
    // PlanWriter's rename (1 to 120 characters, trimmed) or close, for whoever recorded the plan's creation entry or a
    // household's coordinator (Alice), on an open plan; a pot closes only once it holds nothing.
    [`PATCH ${base}`]: write("rename", (_, body) => {
      if (body.closed === true) state.plan.closed = true;
      else state.plan.title = (body.title as string).trim();
    }, (body) => {
      const p = state.plan;
      const made = state.activity.some((e) => ["collection", "goal", "bill", "budget", "scheduled"].includes(e.action as string) && e.actorId === ME);
      const manager = made || kind === "household";
      const title = typeof body.title === "string" ? body.title.trim() : null;
      if (p.closed) return bad("This record is closed.");
      if (title !== null && body.closed == null) {
        return manager && title.length > 0 && title.length <= 120 ? null : bad("Only the creator or coordinator can rename it, up to 120 characters.");
      }
      if (body.title == null && body.closed === true) return manager && (p.usedMinor === 0 || p.kind !== "pot") ? null : bad("Return or allocate funds before closing.");
      return bad("Send a new title, or closed as true to close the plan.");
    }, (body) => ({ action: body.closed === true ? "cancel" : "rename", amountMinor: 0, date: "2026-12-21" })),
  };
  const ledger = fakeLedger(routes);
  return {
    ...ledger, state, detail, base, planId: start.id,
    planGets: () => ledger.calls.filter((c) => c.method === "GET" && c.path === base).length,
    posts: () => ledger.calls.filter((c) => c.method === "POST"),
  };
}

type Server = ReturnType<typeof planServer>;

async function mount(server: Server, { sub = "alice", onEdit }: { sub?: string; onEdit?: (action: "stop" | "reverse", month: string) => void } = {}) {
  const store = memoryStore();
  const tokens = (user: string) => ({ accessToken: fakeAccessToken(user), refreshToken: "r", expiresAt: Math.floor(Date.now() / 1000) + 3600 });
  await store.set("kitty.tokens", JSON.stringify(tokens(sub)));
  const client = fakeAuthClient();
  const auth: Session = { current: null };
  await render(
    <AuthProvider client={client} store={store}>
      <Probe into={auth} />
      <LedgerProvider client={server.client}>
        <OfflineProvider>
          <SignedIn>
            <PlanDetail groupId={G} planId={server.planId} groupName="Flat 4" reactions={queue} onEdit={onEdit} />
          </SignedIn>
        </OfflineProvider>
      </LedgerProvider>
    </AuthProvider>,
  );
  return {
    /** Another account signs in on this phone while the plan is open. */
    async switchTo(user: string) {
      jest.mocked(client.login).mockResolvedValueOnce({ kind: "signedIn", tokens: tokens(user) });
      await act(async () => void (await auth.current!.login({ email: `${user}@example.com`, password: "pw" })));
    },
  };
}

/** As the app's signed-in routes: the screen mounts once the account is known. */
function SignedIn({ children }: { children: ReactNode }) {
  return useAuth().userKey ? <>{children}</> : null;
}

type Session = { current: ReturnType<typeof useAuth> | null };
function Probe({ into }: { into: Session }) {
  into.current = useAuth();
  return null;
}

/** The plan is on screen and the hub's catch-up read is done, so nothing reads it again unasked. */
async function opened(server: Server, title: string) {
  expect(await screen.findByRole("header", { name: title })).toBeTruthy();
  await waitFor(() => expect(server.planGets()).toBe(2));
}

/** Starts `action`, types `amount` into `field`, picks `paidAs` if given, and opens the review. */
async function reviewing(action: string, field: string, amount: string, paidAs?: string) {
  await fireEvent.press(screen.getByRole("button", { name: action }));
  await fireEvent.changeText(await screen.findByLabelText(field), amount);
  if (paidAs) await fireEvent.press(screen.getByRole("radio", { name: paidAs }));
  await fireEvent.press(screen.getByRole("button", { name: "Review" }));
  expect(await screen.findByRole("header", { name: "Check before saving" })).toBeTruthy();
}

const confirmButton = (heading: string) => screen.getByRole("button", { name: `Confirm: ${heading}` });
const headline = (label: string) => screen.getByLabelText(label);
const history = () => screen.queryAllByLabelText(/^(You|Bob) (added|pledged|paid) /).map((e) => e.props.accessibilityLabel);
const connection = (up: boolean) => act(async () => networkListeners.forEach((l) => l({ isConnected: up, isInternetReachable: up })));

describe("what the details hand over to the group's focused editor", () => {
  const stop = () => screen.queryByRole("button", { name: /^Stop monthly bills/ });
  const reverse = () => screen.queryByRole("button", { name: /^Reverse an entry/ });

  test("a monthly bill I made, with a payment of mine: both offered, each handing over its month and nothing else; nothing sent", async () => {
    const server = planServer(bill({ monthly: true }));
    server.state.activity = [event({ itemId: BILL, action: "pay", amountMinor: 20000 }), event({ itemId: BILL, action: "bill", amountMinor: 124000 })];
    const onEdit = jest.fn();
    await mount(server, { onEdit });
    await opened(server, "Electricity");
    await fireEvent.press(stop()!);
    expect(onEdit).toHaveBeenLastCalledWith("stop", "2026-12");
    await fireEvent.press(reverse()!);
    expect(onEdit).toHaveBeenLastCalledWith("reverse", "2026-12");
    expect(server.posts()).toEqual([]);
  });

  test("someone else's bill, not coordinating, and only their payments: neither is offered", async () => {
    const server = planServer(bill({ monthly: true }));
    server.state.activity = [event({ itemId: BILL, action: "pay", actorId: BOB }), event({ itemId: BILL, action: "bill", actorId: BOB, amountMinor: 124000 })];
    await mount(server, { onEdit: jest.fn() });
    await opened(server, "Electricity");
    expect(stop()).toBeNull();
    expect(reverse()).toBeNull();
  });

  test("a pot: my pledge is handed over; my contribution isn't, as the pot's own corrections reverse it", async () => {
    const server = planServer(pot({ pledgedMinor: 5000 }));
    server.state.activity = [event({ action: "contribute", amountMinor: 1000 })];
    await mount(server, { onEdit: jest.fn() });
    await opened(server, "Cape Town trip");
    expect(reverse()).toBeNull();
    await screen.unmount();

    const pledged = planServer(pot({ pledgedMinor: 5000 }));
    pledged.state.activity = [event({ action: "pledge", amountMinor: 5000 })];
    await mount(pledged, { onEdit: jest.fn() });
    await opened(pledged, "Cape Town trip");
    expect(reverse()).toBeTruthy();
    expect(stop()).toBeNull();
  });

  test("offline: still shown, but can't be opened; without a way to hand over, nothing is shown", async () => {
    const server = planServer(bill({ monthly: true }));
    server.state.activity = [event({ itemId: BILL, action: "bill", amountMinor: 124000 })];
    await mount(server, { onEdit: jest.fn() });
    await opened(server, "Electricity");
    await connection(false);
    expect(stop()!.props.accessibilityState).toMatchObject({ disabled: true });
    await screen.unmount();

    const plain = planServer(bill({ monthly: true }));
    plain.state.activity = [event({ itemId: BILL, action: "bill", amountMinor: 124000 })];
    await mount(plain);
    await opened(plain, "Electricity");
    expect(stop()).toBeNull();
  });
});

describe("showing a plan", () => {
  test("says it's loading, then a pot's figures, how far it's got, and its history, newest first", async () => {
    const server = planServer(pot({ pledgedMinor: 50000 }));
    server.state.activity = [event({ amountMinor: 180000, date: "2026-12-05" }), event({ action: "pledge", actorId: BOB, amountMinor: 50000, date: "2026-12-04" })];
    let release!: () => void;
    server.state.hold = new Promise<void>((r) => (release = r));
    await mount(server);
    expect(await screen.findByLabelText("Loading the plan")).toBeTruthy();
    await act(async () => release());
    expect(await screen.findByRole("header", { name: "Cape Town trip" })).toBeTruthy();
    expect(screen.queryByLabelText("Loading the plan")).toBeNull();
    expect(screen.getByText("Pot · Flat 4")).toBeTruthy();
    expect(headline(`Cape Town trip, Open, ${R(720000)} of ${R(1200000)}, 60% funded`)).toBeTruthy();
    expect(screen.getByTestId("pot-bar")).toBeTruthy();
    for (const fact of [`In the pot: ${R(720000)}`, `Goal: ${R(1200000)}`, `To go: ${R(480000)}`, `Pledged, not yet in: ${R(50000)}`,
      "Kept by: Each person keeps what they put in"]) {
      expect(screen.getByLabelText(fact)).toBeTruthy();
    }
    expect(history()).toEqual([`You added ${R(180000)}, 5 Dec 2026`, `Bob pledged ${R(50000)}, 4 Dec 2026`]);
    expect(screen.getByRole("button", { name: "Add money" })).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "Pledge" })).not.toBeDisabled();
  });

  test("a bill: what's left, when it's due, and who claimed it", async () => {
    await mount(planServer(bill({ claimedBy: BOB })));
    expect(await screen.findByRole("header", { name: "Electricity" })).toBeTruthy();
    expect(screen.getByText("Bill · Flat 4")).toBeTruthy();
    expect(headline(`Electricity, Unpaid, ${R(124000)} left to pay`)).toBeTruthy();
    for (const fact of [`Bill: ${R(124000)}`, `Paid so far: ${R(0)}`, `Left to pay: ${R(124000)}`, "Due: 24 Dec 2099", "Claimed by: Bob"]) {
      expect(screen.getByLabelText(fact)).toBeTruthy();
    }
    expect(screen.getByRole("button", { name: "Record a payment" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add money" })).toBeNull();
    expect(screen.getByText("Nothing recorded yet.")).toBeTruthy();
  });

  test("a bill's invoices, and proof only for my own payments on it, are offered; nothing is read for them unasked", async () => {
    const server = planServer(bill({ usedMinor: 80000, remainingMinor: 44000 }));
    server.state.activity = [
      event({ itemId: BILL, action: "pay", actorId: ME, amountMinor: 50000, date: "2026-12-05" }),
      event({ itemId: BILL, action: "pay", actorId: BOB, amountMinor: 30000, date: "2026-12-04" }),
      event({ itemId: POT, action: "pay", actorId: ME, amountMinor: 1000, date: "2026-12-03" }), // not this plan's
    ];
    await mount(server);
    await opened(server, "Electricity");
    expect(screen.getByRole("header", { name: "Documents" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Invoices" })).toBeTruthy();
    const proof = screen.getAllByRole("button").map((b) => String(b.props.accessibilityLabel)).filter((l) => l.startsWith("Supporting proof"));
    expect(proof).toEqual([`Supporting proof, You paid ${R(50000)}, 5 Dec 2026`]);
    expect(server.calls.filter((c) => c.path.includes("/documents/"))).toEqual([]);
  });

  test("a budget: what the ledger counted against its limit, what's left out, and nothing to add or pay", async () => {
    await mount(planServer(budget(), { missingRates: 2 }));
    expect(await screen.findByRole("header", { name: "Groceries" })).toBeTruthy();
    expect(headline(`Groceries, On track, ${R(90000)} left of ${R(300000)}`)).toBeTruthy();
    for (const fact of [`Spent: ${R(210000)}`, `Limit: ${R(300000)}`, `Left: ${R(90000)}`, "Month: December 2026",
      "Category: Groceries",
      "Counts: Groceries spending this month not counted against another budget, Groceries bills and pots paid from shared funds, and anything counted against this budget"]) {
      expect(screen.getByLabelText(fact)).toBeTruthy();
    }
    expect(screen.getByText(MESSAGES.missingRates)).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  test("pull to refresh reads it again: a budget gone over says by how much", async () => {
    const server = planServer(budget());
    await mount(server);
    await opened(server, "Groceries");
    expect(screen.queryByTestId(/^budget-/, hidden)).toBeNull(); // 70% spent: Kitty stays away
    server.state.version = 8;
    server.state.plan = { ...server.state.plan, usedMinor: 330000, remainingMinor: -30000 };
    await act(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh());
    expect(await screen.findByLabelText(`Groceries, Over budget, ${R(30000)} over ${R(300000)}`)).toBeTruthy();
    expect(screen.getByLabelText(`Over by: ${R(30000)}`)).toBeTruthy();
    expect(server.planGets()).toBe(3);
    // Over: Kitty covers its eyes over the tin, calmly, beside the kind line; a picture only, never over the figures.
    expect(screen.getByTestId("budget-cover", hidden)).toBeTruthy();
    expect(screen.queryByTestId("budget-cover")).toBeNull();
    expect(screen.queryByTestId("budget-peek", hidden)).toBeNull();
  });

  test("a budget at 90% spent: Kitty peeks over its tin; the figures are the ledger's, as before", async () => {
    await mount(planServer(budget({ usedMinor: 270000, remainingMinor: 30000 })));
    expect(await screen.findByRole("header", { name: "Groceries" })).toBeTruthy();
    expect(headline(`Groceries, On track, ${R(30000)} left of ${R(300000)}`)).toBeTruthy();
    expect(screen.getByTestId("budget-peek", hidden)).toBeTruthy();
    expect(screen.getByText("Budget · Flat 4")).toBeTruthy();
  });

  test("live: a newer version reads again; an older answer arriving late never replaces it", async () => {
    const server = planServer(pot());
    await mount(server);
    await opened(server, "Cape Town trip");
    const c = hub.connections[0]!;
    expect(c.invoked).toEqual([{ method: "JoinGroup", args: [G] }]);
    let release!: () => void;
    const older = { ...server.detail(), version: 8, plan: { ...server.state.plan, usedMinor: 750000, remainingMinor: 450000 } };
    server.state.gets.push(() => new Promise<Response>((r) => (release = () => r(json(200, older)))));
    await act(async () => c.emit("PlanChanged", { groupId: G, version: 8 }));
    server.state.version = 9;
    server.state.plan = { ...server.state.plan, usedMinor: 900000, remainingMinor: 300000 };
    await act(async () => c.emit("PlanChanged", { groupId: G, version: 9 }));
    expect(await screen.findByLabelText(`Cape Town trip, Open, ${R(900000)} of ${R(1200000)}, 75% funded`)).toBeTruthy();
    await act(async () => release());
    expect(screen.queryByLabelText(/62% funded$/)).toBeNull();
    expect(headline(`Cape Town trip, Open, ${R(900000)} of ${R(1200000)}, 75% funded`)).toBeTruthy();

    const reads = server.planGets();
    await act(async () => c.emit("PlanChanged", { groupId: G, version: 9 }));
    await act(async () => c.emit("PlanChanged", { groupId: OTHER, version: 99 }));
    expect(server.planGets()).toBe(reads);
    expect(queue.has("alice")).toBe(false); // a refresh never reacts
  });

  test("removed from the group: the plan is gone, and nothing is offered or sent", async () => {
    const server = planServer(pot());
    server.state.member = false;
    await mount(server);
    expect(await screen.findByText(MESSAGES.gone)).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(server.posts()).toHaveLength(0);
  });
});

describe("adding money, pledging and paying", () => {
  test("adding money: the exact amount and what it does are confirmed first; one request keyed by its operation ID; the pencil only once it's confirmed", async () => {
    const server = planServer(pot());
    await mount(server);
    await opened(server, "Cape Town trip");
    await reviewing("Add money", "Amount to add", "1800");
    const heading = `Add ${R(180000)} to Cape Town trip`;
    expect(screen.getByText(heading)).toBeTruthy();
    expect(screen.getByText(R(180000))).toBeTruthy();
    expect(screen.getByText("ZAR")).toBeTruthy();
    for (const line of ["Each person keeps what they put in: this records it as yours, in the pot.", `The pot will have ${R(900000)} of ${R(1200000)}.`,
      "No expense is recorded and nobody owes anything."]) {
      expect(screen.getByText(line)).toBeTruthy();
    }
    expect(server.posts()).toHaveLength(0);
    expect(queue.has("alice")).toBe(false); // nothing on the tap or the review

    await fireEvent.press(confirmButton(heading));
    expect(await screen.findByText(`Saved: ${heading}.`)).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    const [call] = server.posts();
    expect(call!.path).toBe(`${server.base}/contributions`);
    expect(call!.body).toEqual({ id: expect.any(String), version: 7, amountMinor: 180000, date: expect.stringMatching(DAY), note: null });
    expect(call!.headers.get("Idempotency-Key")).toBe(call!.body.id);
    // The ledger's figures straight away.
    expect(headline(`Cape Town trip, Open, ${R(900000)} of ${R(1200000)}, 75% funded`)).toBeTruthy();
    expect(screen.getByLabelText(`To go: ${R(300000)}`)).toBeTruthy();
    expect(history()[0]).toMatch(new RegExp(`^You added ${R(180000)}, `));
    expect(queue.take("alice")).toMatchObject({ kind: "pencil", id: call!.body.id, groupId: G, from: 0.6, to: 0.75, celebrate: false });
    expect(queue.take("alice")).toBeNull();
  });

  test("only up to what's still to go; reaching the goal has Kitty take its glasses off", async () => {
    const server = planServer(pot());
    await mount(server);
    await opened(server, "Cape Town trip");
    await fireEvent.press(screen.getByRole("button", { name: "Add money" }));
    await fireEvent.changeText(screen.getByLabelText("Amount to add"), "4800,01");
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(`Only ${R(480000)} is still to go. Add up to that.`)).toBeTruthy();
    expect(screen.queryByRole("header", { name: "Check before saving" })).toBeNull();

    await fireEvent.changeText(screen.getByLabelText("Amount to add"), "4800");
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(`That reaches the goal of ${R(1200000)}.`)).toBeTruthy();
    await fireEvent.press(confirmButton(`Add ${R(480000)} to Cape Town trip`));
    expect(await screen.findByLabelText(`Cape Town trip, Goal reached, ${R(1200000)} of ${R(1200000)}, 100% funded`)).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    expect(queue.take("alice")).toMatchObject({ kind: "pencil", to: 1, celebrate: true });
    expect(screen.queryByRole("button", { name: "Add money" })).toBeNull(); // full: pledges only
    expect(screen.getByRole("button", { name: "Pledge" })).toBeTruthy();
  });

  test("a lost reply: only the very same one goes again, nothing else can start meanwhile, and Kitty reacts once", async () => {
    const server = planServer(pot());
    await mount(server);
    await opened(server, "Cape Town trip");
    await reviewing("Add money", "Amount to add", "1800");
    const heading = `Add ${R(180000)} to Cape Town trip`;
    server.state.loseNextReply = true; // it lands; the answer never comes
    await fireEvent.press(confirmButton(heading));
    expect(await screen.findByText(MESSAGES.uncertain)).toBeTruthy();
    expect(server.state.plan.usedMinor).toBe(900000);
    expect(queue.has("alice")).toBe(false); // never on a failure
    expect(screen.getByText(heading)).toBeTruthy(); // what goes again, as it was

    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByText("Your last one is waiting for an answer.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add money" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Pledge" })).toBeDisabled();
    expect(screen.queryByLabelText("Amount to add")).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: "Check the one waiting for an answer" }));
    expect(screen.getByText(heading)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Send the same again" }));
    expect(await screen.findByText(`Saved: ${heading}.`)).toBeTruthy();
    expect(server.posts()).toHaveLength(2);
    const [first, second] = server.posts();
    expect(second!.body).toEqual(first!.body);
    expect(second!.headers.get("Idempotency-Key")).toBe(first!.headers.get("Idempotency-Key"));
    expect(server.state.plan.usedMinor).toBe(900000); // saved once
    expect(headline(`Cape Town trip, Open, ${R(900000)} of ${R(1200000)}, 75% funded`)).toBeTruthy();
    expect(queue.take("alice")).toMatchObject({ kind: "pencil", id: first!.body.id });
    expect(queue.take("alice")).toBeNull();
    expect(screen.queryByText("Your last one is waiting for an answer.")).toBeNull();
  });

  test("a bill paid in full, split equally by the casual group's default: each person's exact part and who owes whom first, then its check", async () => {
    const server = planServer(bill());
    await mount(server);
    await opened(server, "Electricity");
    await fireEvent.press(screen.getByRole("button", { name: "Record a payment" }));
    // The group's approved default with Bob in it: split equally, Just me a tap away, nothing sent until the review is confirmed.
    expect(screen.getByRole("radio", { name: "Split equally" })).toBeSelected();
    expect(screen.getByRole("radio", { name: "Just me" })).not.toBeSelected();
    expect(screen.queryByRole("radio", { name: "Household money" })).toBeNull();
    await fireEvent.changeText(screen.getByLabelText("Amount paid"), "1240");
    expect(screen.queryByRole("radio", { name: "Split by shares" })).toBeNull();
    expect(screen.queryByLabelText("Shares for Bob")).toBeNull(); // a casual group splits equally: no shares to give
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    const heading = `Pay ${R(124000)} towards Electricity`;
    expect(await screen.findByText(heading)).toBeTruthy();
    for (const line of ["That pays the bill in full.", "Recorded as an expense you paid, split equally between you and Bob.", "Bob owes you their share.",
      `You: ${R(62000)}`, `Bob: ${R(62000)}`]) {
      expect(screen.getByText(line)).toBeTruthy();
    }

    await fireEvent.press(confirmButton(heading));
    expect(await screen.findByText(`Saved: ${heading}.`)).toBeTruthy();
    const [call] = server.posts();
    expect(call!.path).toBe(`${server.base}/payments`);
    expect(call!.body).toEqual({
      id: expect.any(String), version: 7, amountMinor: 124000, date: expect.stringMatching(DAY), note: null, expenseId: null, pooled: false,
      weights: { [ME]: 1, [BOB]: 1 },
    });
    expect(call!.headers.get("Idempotency-Key")).toBe(call!.body.id);
    expect(headline(`Electricity, Paid, ${R(124000)} paid`)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Record a payment" })).toBeNull();
    expect(queue.take("alice")).toMatchObject({ kind: "check", id: call!.body.id });
  });

  test("in a household, household money pays with no expense and nobody owing; part of a bill rings its bell, never a PAID stamp", async () => {
    const server = planServer(bill(), { kind: "household" });
    await mount(server);
    await opened(server, "Electricity");
    await reviewing("Record a payment", "Amount paid", "200", "Household money");
    for (const line of [`${R(104000)} will be left to pay.`, "Paid from household money: no expense is recorded and nobody owes anything."]) {
      expect(screen.getByText(line)).toBeTruthy();
    }
    await fireEvent.press(confirmButton(`Pay ${R(20000)} towards Electricity`));
    expect(await screen.findByText(`Saved: Pay ${R(20000)} towards Electricity.`)).toBeTruthy();
    expect(server.posts()[0]!.body).toMatchObject({ amountMinor: 20000, pooled: true, weights: null, expenseId: null });
    expect(headline(`Electricity, Unpaid, ${R(104000)} left to pay`)).toBeTruthy();
    expect(queue.take("alice")).toMatchObject({ kind: "ring", id: server.posts()[0]!.body.id });
    expect(queue.take("alice")).toBeNull();
  });

  test("a pledge is a promise: saved with no money moved and no reaction", async () => {
    const server = planServer(pot());
    await mount(server);
    await opened(server, "Cape Town trip");
    await reviewing("Pledge", "Amount to pledge", "500");
    expect(screen.getByText("A promise, not money: nothing is paid and nobody owes anything.")).toBeTruthy();
    await fireEvent.press(confirmButton(`Pledge ${R(50000)} to Cape Town trip`));
    expect(await screen.findByText(`Saved: Pledge ${R(50000)} to Cape Town trip.`)).toBeTruthy();
    const [call] = server.posts();
    expect(call!.path).toBe(`${server.base}/pledges`);
    expect(call!.body).toEqual({ id: expect.any(String), version: 7, amountMinor: 50000, note: null });
    expect(screen.getByLabelText(`Pledged, not yet in: ${R(50000)}`)).toBeTruthy();
    expect(screen.getByLabelText(`In the pot: ${R(720000)}`)).toBeTruthy();
    expect(queue.has("alice")).toBe(false);
  });
});

describe("spending from a pot its holder keeps", () => {
  /** Alice holds this pot: R 3000,00 of its R 5000,00 goal in. */
  const held = (over: Partial<PlanResource> = {}) => pot({ custody: "holder", holderId: ME, targetMinor: 500000, usedMinor: 300000, remainingMinor: 200000, ...over });
  const SPEND = "Spend from the pot";
  /** Each spend in the history as read out, newest first. */
  const spends = () => screen.queryAllByLabelText(/^You spent /).map((e) => e.props.accessibilityLabel as string);

  test("the holder: the exact amount, what's held and what's left confirmed first; one spend keyed by its operation ID; the ledger's figures, goal untouched, no reaction", async () => {
    const server = planServer(held({ pledgedMinor: 20000 }));
    await mount(server);
    await opened(server, "Cape Town trip");
    expect(screen.getByLabelText(`In the pot: ${R(300000)}`)).toBeTruthy();
    expect(screen.getByLabelText("Kept by: You")).toBeTruthy();
    expect(screen.getByLabelText(`Pledged, not yet in: ${R(20000)}`)).toBeTruthy();
    await reviewing(SPEND, "Amount spent", "120");
    const heading = `Spend ${R(12000)} from Cape Town trip`;
    expect(screen.getByText(heading)).toBeTruthy();
    expect(screen.getByText(R(12000))).toBeTruthy();
    for (const line of [`You hold ${R(300000)}: ${R(288000)} will be left in the pot.`,
      "Paid from the money you hold for the pot: no expense is recorded and nobody owes anything.",
      `Pledges (${R(20000)}) aren't money in the pot, so they can't be spent.`, `The goal stays ${R(500000)}.`]) {
      expect(screen.getByText(line)).toBeTruthy();
    }
    expect(server.posts()).toHaveLength(0); // nothing goes on the review

    await fireEvent.press(confirmButton(heading));
    expect(await screen.findByText(`Saved: ${heading}.`)).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    const [call] = server.posts();
    expect(call!.path).toBe(`${server.base}/spends`);
    expect(call!.body).toEqual({ id: expect.any(String), version: 7, amountMinor: 12000, date: expect.stringMatching(DAY), note: null, expenseId: null, pooled: true });
    expect(call!.headers.get("Idempotency-Key")).toBe(call!.body.id);
    // The ledger's figures straight away: less held, the goal and what's to go as they were, pledges apart.
    for (const fact of [`In the pot: ${R(288000)}`, `Goal: ${R(500000)}`, `To go: ${R(200000)}`, `Pledged, not yet in: ${R(20000)}`]) {
      expect(screen.getByLabelText(fact)).toBeTruthy();
    }
    expect(spends()).toEqual([expect.stringMatching(new RegExp(`^You spent ${R(12000)} from it, `))]);
    expect(queue.has("alice")).toBe(false); // money out earns no reaction
  });

  test("a minor unit over what's held is refused; exactly all of it is said so, and then there's nothing to spend", async () => {
    const server = planServer(held());
    await mount(server);
    await opened(server, "Cape Town trip");
    await fireEvent.press(screen.getByRole("button", { name: SPEND }));
    await fireEvent.changeText(screen.getByLabelText("Amount spent"), "3000,01");
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(`You hold ${R(300000)}. Spend up to that.`)).toBeTruthy();
    expect(screen.queryByRole("header", { name: "Check before saving" })).toBeNull();

    await fireEvent.changeText(screen.getByLabelText("Amount spent"), "3000");
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(`You hold ${R(300000)}: this spends all of it, and nothing will be left in the pot.`)).toBeTruthy();
    await fireEvent.press(confirmButton(`Spend ${R(300000)} from Cape Town trip`));
    expect(await screen.findByText(`Saved: Spend ${R(300000)} from Cape Town trip.`)).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    expect(screen.getByLabelText(`In the pot: ${R(0)}`)).toBeTruthy();
    expect(screen.queryByRole("button", { name: SPEND })).toBeNull();
    expect(screen.getByRole("button", { name: "Add money" })).toBeTruthy();
    expect(queue.has("alice")).toBe(false);
  });

  test("someone else holds it: nothing to spend", async () => {
    await mount(planServer(held({ holderId: BOB })));
    expect(await screen.findByLabelText("Kept by: Bob")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add money" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: SPEND })).toBeNull();
  });

  test("each person keeps their own part: nothing to spend, whatever they put in", async () => {
    const server = planServer(pot());
    server.state.activity = [event({ amountMinor: 180000 })];
    await mount(server);
    expect(await screen.findByLabelText("Kept by: Each person keeps what they put in")).toBeTruthy();
    expect(screen.queryByRole("button", { name: SPEND })).toBeNull();
  });

  test("a lost reply: only the very same spend goes again, nothing else can start meanwhile, and it's spent once", async () => {
    const server = planServer(held());
    await mount(server);
    await opened(server, "Cape Town trip");
    await reviewing(SPEND, "Amount spent", "120");
    const heading = `Spend ${R(12000)} from Cape Town trip`;
    server.state.loseNextReply = true; // it lands; the answer never comes
    await fireEvent.press(confirmButton(heading));
    expect(await screen.findByText(MESSAGES.uncertain)).toBeTruthy();
    expect(server.state.plan.usedMinor).toBe(288000);
    expect(screen.getByText(heading)).toBeTruthy(); // what goes again, as it was

    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByText("Your last one is waiting for an answer.")).toBeTruthy();
    for (const name of [SPEND, "Add money", "Pledge"]) expect(screen.getByRole("button", { name })).toBeDisabled();

    await fireEvent.press(screen.getByRole("button", { name: "Check the one waiting for an answer" }));
    await fireEvent.press(screen.getByRole("button", { name: "Send the same again" }));
    expect(await screen.findByText(`Saved: ${heading}.`)).toBeTruthy();
    const [first, second] = server.posts();
    expect(server.posts()).toHaveLength(2);
    expect(second!.body).toEqual(first!.body);
    expect(second!.headers.get("Idempotency-Key")).toBe(first!.headers.get("Idempotency-Key"));
    expect(server.state.plan.usedMinor).toBe(288000); // spent once
    expect(screen.getByLabelText(`In the pot: ${R(288000)}`)).toBeTruthy();
    expect(screen.queryByText("Your last one is waiting for an answer.")).toBeNull();
    expect(queue.has("alice")).toBe(false);
  });

  test("the pot changed first: not saved, the new figures shown, and it's confirmed again against what's held now", async () => {
    const server = planServer(held());
    await mount(server);
    await opened(server, "Cape Town trip");
    await reviewing(SPEND, "Amount spent", "120");
    // Bob's contribution, with no live event about it yet.
    server.state.version = 8;
    server.state.plan = { ...server.state.plan, usedMinor: 350000, remainingMinor: 150000 };
    await fireEvent.press(confirmButton(`Spend ${R(12000)} from Cape Town trip`));
    expect(await screen.findByText(MESSAGES.stale)).toBeTruthy();
    expect(await screen.findByLabelText(`In the pot: ${R(350000)}`)).toBeTruthy();

    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(`You hold ${R(350000)}: ${R(338000)} will be left in the pot.`)).toBeTruthy();
    await fireEvent.press(confirmButton(`Spend ${R(12000)} from Cape Town trip`));
    expect(await screen.findByText(`Saved: Spend ${R(12000)} from Cape Town trip.`)).toBeTruthy();
    const [first, second] = server.posts();
    expect([first!.body.version, second!.body.version]).toEqual([7, 8]);
    expect(second!.body.id).not.toBe(first!.body.id);
    expect(server.state.plan.usedMinor).toBe(338000);
  });

  test("the ledger holds less than the screen shows: its reason, back on the form, nothing kept or spent", async () => {
    const server = planServer(held());
    await mount(server);
    await opened(server, "Cape Town trip");
    server.state.plan.usedMinor = 5000; // the same version, so nothing on screen knows yet
    await reviewing(SPEND, "Amount spent", "120");
    await fireEvent.press(confirmButton(`Spend ${R(12000)} from Cape Town trip`));
    expect(await screen.findByText("Only allocate funds you hold.")).toBeTruthy();
    expect(screen.getByLabelText("Amount spent")).toBeTruthy();
    expect(screen.queryByText("Your last one is waiting for an answer.")).toBeNull();
    expect(server.state.plan.usedMinor).toBe(5000);
    expect(queue.has("alice")).toBe(false);
  });

  test("offline: nothing is sent", async () => {
    const server = planServer(held());
    await mount(server);
    await opened(server, "Cape Town trip");
    await reviewing(SPEND, "Amount spent", "120");
    await connection(false);
    await fireEvent.press(confirmButton(`Spend ${R(12000)} from Cape Town trip`));
    expect(await screen.findByText(MESSAGES.offline)).toBeTruthy();
    expect(server.posts()).toHaveLength(0);
    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: SPEND })).toBeDisabled();
  });

  test("another account signs in while it's out: its answer shows nowhere", async () => {
    const server = planServer(held());
    const { switchTo } = await mount(server);
    await opened(server, "Cape Town trip");
    await reviewing(SPEND, "Amount spent", "120");
    let release!: () => void;
    server.state.holdWrites = new Promise<void>((r) => (release = r));
    await fireEvent.press(confirmButton(`Spend ${R(12000)} from Cape Town trip`));
    await waitFor(() => expect(server.posts()).toHaveLength(1));

    await switchTo("bob");
    expect(await screen.findByRole("button", { name: "Add money" })).toBeTruthy();
    expect(screen.queryByRole("header", { name: "Check before saving" })).toBeNull();
    await act(async () => release());
    await waitFor(() => expect(server.state.answered).toBeGreaterThan(0));
    await act(() => new Promise<void>((r) => setTimeout(r, 0)));
    expect(server.state.plan.usedMinor).toBe(288000);
    expect(screen.queryByText(/^Saved: /)).toBeNull();
    expect(screen.queryByText("Your last one is waiting for an answer.")).toBeNull();
    expect(server.posts()).toHaveLength(1);
    expect(queue.has("alice")).toBe(false);
    expect(queue.has("bob")).toBe(false);
  });
});

describe("giving money back and taking it out", () => {
  const GIVE = "Give money back";
  const HEADING = `Give ${R(50000)} back to Bob from Cape Town trip`;
  /**
   * Alice keeps this pot, asking R 2000,00 of each person: R 1000,00 of hers, R 2000,00 of Bob's and R 500,00 of Cat's
   * in, and she spent R 300,00. In: 3500 - 300; to go: 12000 - 3500; her ask left: 2000 - 1000.
   */
  function kept() {
    const server = planServer(pot({ custody: "holder", holderId: ME, usedMinor: 320000, remainingMinor: 850000, askPerMemberMinor: 200000, askLeftMinor: 100000 }));
    server.state.members = [member(ME, "Alice"), member(BOB, "Bob"), member(CAT, "Cat")];
    server.state.activity = [
      event({ action: "spend", actorId: ME, amountMinor: 30000 }),
      event({ action: "deposit", actorId: CAT, amountMinor: 50000, memberId: ME }),
      event({ action: "deposit", actorId: BOB, amountMinor: 200000, memberId: ME }),
      event({ action: "deposit", actorId: ME, amountMinor: 100000, memberId: ME }),
    ];
    return server;
  }
  const recipient = (name: string, minor: number) => screen.getByRole("radio", { name: `${name} · ${R(minor)} in` });
  /** An amount as a label query sees it, its spaces normalised, so a RegExp built from it matches. */
  const plain = (minor: number) => R(minor).replace(/\s+/g, " ");
  const people = () => screen.queryAllByTestId("pot-person").map((e) => e.props.accessibilityLabel as string);
  const refresh = () => act(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh());

  /** Opens the form to give money back, picks who gets it, types `amount` and opens the review. */
  async function giving(to: string, credited: number, amount: string) {
    await fireEvent.press(screen.getByRole("button", { name: GIVE }));
    expect(await screen.findByRole("header", { name: GIVE })).toBeTruthy();
    await fireEvent.press(recipient(to, credited));
    await fireEvent.changeText(screen.getByLabelText("Amount to give back"), amount);
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByRole("header", { name: "Check before saving" })).toBeTruthy();
  }

  test("the holder: who gets it is picked, never assumed; the exact figures confirmed first; one refund keyed by its operation ID; only recorded, no reaction", async () => {
    const server = kept();
    await mount(server);
    await opened(server, "Cape Town trip");
    await fireEvent.press(screen.getByRole("button", { name: GIVE }));
    expect(await screen.findByRole("header", { name: GIVE })).toBeTruthy();
    expect(screen.getByText(`You hold ${R(320000)} for the pot. Give back up to what someone has in, and no more than is in the pot.`)).toBeTruthy();
    expect(screen.getByText("Kitty only records it: hand the money over yourself.")).toBeTruthy();
    for (const [name, minor] of [["You", 100000], ["Bob", 200000], ["Cat", 50000]] as const) expect(recipient(name, minor)).not.toBeSelected();
    await fireEvent.changeText(screen.getByLabelText("Amount to give back"), "500");
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(RETURN_MESSAGES.recipient)).toBeTruthy();
    expect(screen.queryByRole("header", { name: "Check before saving" })).toBeNull();

    await fireEvent.press(recipient("Bob", 200000));
    expect(recipient("Bob", 200000)).toBeSelected();
    expect(screen.getByText(`Up to ${R(200000)} to Bob.`)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByRole("header", { name: "Check before saving" })).toBeTruthy();
    expect(screen.getByText(HEADING)).toBeTruthy();
    for (const line of [
      `This records that you gave Bob ${R(50000)} back from the money you hold for the pot.`,
      `Bob's money in goes from ${R(200000)} to ${R(150000)}.`,
      `${R(270000)} will be left in the pot.`,
      `To go for the goal of ${R(1200000)} will be ${R(900000)}.`,
      `Bob will have ${R(50000)} of the ${R(200000)} asked still to put in.`,
      "Kitty moves no money: hand it to Bob yourself. No expense is recorded and nobody owes anything.",
    ]) {
      expect(screen.getByText(line)).toBeTruthy();
    }
    expect(server.posts()).toHaveLength(0); // nothing goes on the review

    await fireEvent.press(confirmButton(HEADING));
    expect(await screen.findByText(`Saved: ${HEADING}.`)).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    const [call] = server.posts();
    expect(call!.path).toBe(`${server.base}/refunds`);
    expect(call!.body).toEqual({ id: expect.any(String), version: 7, memberId: BOB, amountMinor: 50000, date: expect.stringMatching(DAY), note: null });
    expect(call!.headers.get("Idempotency-Key")).toBe(call!.body.id);
    // The ledger's figures straight away, and the breakdown from its history.
    for (const fact of [`In the pot: ${R(270000)}`, `To go: ${R(900000)}`, `Refunded: ${R(50000)}`]) expect(screen.getByLabelText(fact)).toBeTruthy();
    expect(people()[1]).toBe(`Bob: Put in ${R(200000)}, ${R(50000)} refunded: ${R(150000)} net. ${R(50000)} of the ${R(200000)} asked still to put in.`);
    expect(screen.getByLabelText(new RegExp(`^You refunded ${plain(50000)} to Bob, `))).toBeTruthy();
    expect(queue.has("alice")).toBe(false); // money out earns no reaction
  });

  test("a minor unit over what someone has in is refused before any review or request", async () => {
    const server = kept();
    await mount(server);
    await opened(server, "Cape Town trip");
    await fireEvent.press(screen.getByRole("button", { name: GIVE }));
    await fireEvent.press(recipient("Cat", 50000));
    await fireEvent.changeText(screen.getByLabelText("Amount to give back"), "500,01");
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(`Cat has ${R(50000)} in. Give back up to that.`)).toBeTruthy();
    expect(screen.queryByRole("header", { name: "Check before saving" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: GIVE })).toBeTruthy();
    expect(server.posts()).toHaveLength(0);
  });

  test.each([
    ["someone else holds it", () => {
      const server = planServer(pot({ custody: "holder", holderId: BOB, usedMinor: 1000, remainingMinor: 1199000 }));
      server.state.activity = [event({ action: "deposit", actorId: ME, amountMinor: 1000, memberId: BOB })];
      return server;
    }, false],
    ["my pot's history doesn't add up to its figures", () => planServer(pot({ custody: "holder", holderId: ME, usedMinor: 320000, remainingMinor: 880000 })), true],
    ["a pot each keeps whose history doesn't add up", () => planServer(pot()), true],
  ])("%s: nothing to give back or take out", async (_, make, said) => {
    const server = make();
    await mount(server);
    await opened(server, "Cape Town trip");
    expect(screen.getByRole("button", { name: "Add money" })).toBeTruthy();
    for (const name of [GIVE, "Take money out", "Spend from my part"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByText(RETURN_MESSAGES.withheld) !== null).toBe(said);
  });

  test("a lost reply: only the very same refund goes again, nothing else can start meanwhile, and it's refunded once", async () => {
    const server = kept();
    await mount(server);
    await opened(server, "Cape Town trip");
    await giving("Bob", 200000, "500");
    server.state.loseNextReply = true; // it lands; the answer never comes
    await fireEvent.press(confirmButton(HEADING));
    expect(await screen.findByText(MESSAGES.uncertain)).toBeTruthy();
    expect(server.state.plan.usedMinor).toBe(270000);
    expect(screen.getByText(HEADING)).toBeTruthy(); // what goes again, as it was

    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByText("Your last one is waiting for an answer.")).toBeTruthy();
    for (const name of [GIVE, "Spend from the pot", "Add money", "Pledge"]) expect(screen.getByRole("button", { name })).toBeDisabled();

    await fireEvent.press(screen.getByRole("button", { name: "Check the one waiting for an answer" }));
    await fireEvent.press(screen.getByRole("button", { name: "Send the same again" }));
    expect(await screen.findByText(`Saved: ${HEADING}.`)).toBeTruthy();
    const [first, second] = server.posts();
    expect(server.posts()).toHaveLength(2);
    expect(second!.body).toEqual(first!.body);
    expect(second!.headers.get("Idempotency-Key")).toBe(first!.headers.get("Idempotency-Key"));
    expect(server.state.plan.usedMinor).toBe(270000); // refunded once
    expect(screen.getByLabelText(`In the pot: ${R(270000)}`)).toBeTruthy();
    expect(screen.queryByText("Your last one is waiting for an answer.")).toBeNull();
  });

  test("the pot changed first: not saved, the new figures shown, and confirmed again against them as a new operation", async () => {
    const server = kept();
    await mount(server);
    await opened(server, "Cape Town trip");
    await giving("Bob", 200000, "500");
    // Cat's pledge, with no live event about it yet.
    server.state.version = 8;
    server.state.plan = { ...server.state.plan, pledgedMinor: 10000 };
    server.state.activity.unshift(event({ action: "pledge", actorId: CAT, amountMinor: 10000 }));
    await fireEvent.press(confirmButton(HEADING));
    expect(await screen.findByText(MESSAGES.stale)).toBeTruthy();
    expect(await screen.findByLabelText(`Pledged, not yet in: ${R(10000)}`)).toBeTruthy();

    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    await fireEvent.press(confirmButton(HEADING));
    expect(await screen.findByText(`Saved: ${HEADING}.`)).toBeTruthy();
    const [first, second] = server.posts();
    expect([first!.body.version, second!.body.version]).toEqual([7, 8]);
    expect(second!.body.id).not.toBe(first!.body.id);
    expect(server.state.plan.usedMinor).toBe(270000);
  });

  test("Bob leaves the group between the review and the confirm: nothing sent, and he's no longer someone to give back to", async () => {
    const server = kept();
    await mount(server);
    await opened(server, "Cape Town trip");
    await giving("Bob", 200000, "500");
    server.state.members = [member(ME, "Alice"), member(CAT, "Cat")]; // the plan's version doesn't change
    await refresh();
    expect(await screen.findByLabelText(new RegExp(`^A former member: Put in ${plain(200000)}`))).toBeTruthy();
    await fireEvent.press(confirmButton(HEADING));
    expect(await screen.findByText(MESSAGES.stale)).toBeTruthy();
    expect(server.posts()).toHaveLength(0);
    expect(await screen.findByLabelText("Amount to give back")).toBeTruthy();
    expect(screen.queryByRole("radio", { name: /^Bob · / })).toBeNull();
    expect(recipient("Cat", 50000)).toBeTruthy();
  });

  test("the ledger says Bob has less in than the screen shows: its reason, back on the form, nothing kept or refunded", async () => {
    const server = kept();
    await mount(server);
    await opened(server, "Cape Town trip");
    // A refund at the same version, so nothing on screen knows yet.
    server.state.activity.unshift(event({ action: "refund", actorId: ME, amountMinor: 180000, memberId: BOB }));
    await giving("Bob", 200000, "500");
    await fireEvent.press(confirmButton(HEADING));
    expect(await screen.findByText("The collector can refund only available contributor credit.")).toBeTruthy();
    expect(screen.getByLabelText("Amount to give back")).toBeTruthy();
    expect(screen.queryByText("Your last one is waiting for an answer.")).toBeNull();
    expect(server.state.plan.usedMinor).toBe(320000);
  });

  test("offline: nothing is sent, and nothing new starts", async () => {
    const server = kept();
    await mount(server);
    await opened(server, "Cape Town trip");
    await giving("Bob", 200000, "500");
    await connection(false);
    await fireEvent.press(confirmButton(HEADING));
    expect(await screen.findByText(MESSAGES.offline)).toBeTruthy();
    expect(server.posts()).toHaveLength(0);
    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: GIVE })).toBeDisabled();
    expect(screen.getByText(MESSAGES.offline)).toBeTruthy();
  });

  test("each person keeps their own: I take out, then spend, only what I hold, each confirmed exactly first and recorded once", async () => {
    const server = planServer(pot());
    server.state.activity = [
      event({ action: "withdraw", actorId: ME, amountMinor: 50000 }),
      event({ action: "contribute", actorId: ME, amountMinor: 470000 }),
      event({ action: "contribute", actorId: BOB, amountMinor: 300000 }),
    ];
    await mount(server);
    await opened(server, "Cape Town trip");
    for (const name of [GIVE, "Spend from the pot"]) expect(screen.queryByRole("button", { name })).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: "Take money out" }));
    expect(screen.getByText(`You hold ${R(420000)} of the pot's money. Take out up to that.`)).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Amount to take out"), "4200,01");
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(`You hold ${R(420000)}. Take out up to that.`)).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Amount to take out"), "200");
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    const out = `Take ${R(20000)} out of Cape Town trip`;
    expect(await screen.findByText(out)).toBeTruthy();
    for (const line of [
      `You hold ${R(420000)} of the pot's money: ${R(400000)} of it will be left yours.`, `${R(700000)} will be left in the pot.`,
      `To go for the goal of ${R(1200000)} will be ${R(500000)}.`,
      "This records that you took your own money back. Kitty moves no money: no expense is recorded and nobody owes anything.",
    ]) {
      expect(screen.getByText(line)).toBeTruthy();
    }
    expect(server.posts()).toHaveLength(0);
    await fireEvent.press(confirmButton(out));
    expect(await screen.findByText(`Saved: ${out}.`)).toBeTruthy();
    expect(server.posts()[0]!.path).toBe(`${server.base}/withdrawals`);
    expect(server.posts()[0]!.body).toEqual({ id: expect.any(String), version: 7, amountMinor: 20000, date: expect.stringMatching(DAY), note: null });
    expect(screen.getByLabelText(`In the pot: ${R(700000)}`)).toBeTruthy();
    expect(people()[0]).toBe(`You: Put in ${R(470000)}, took out ${R(70000)}: ${R(400000)} net. Holds ${R(400000)} of the pot's money.`);

    await reviewing("Spend from my part", "Amount spent", "100");
    const spent = `Spend ${R(10000)} from your part of Cape Town trip`;
    expect(screen.getByText(`You hold ${R(400000)} of the pot's money: ${R(390000)} of it will be left yours.`)).toBeTruthy();
    expect(screen.getByText("Paid from the money you hold for the pot: no expense is recorded and nobody owes anything.")).toBeTruthy();
    await fireEvent.press(confirmButton(spent));
    expect(await screen.findByText(`Saved: ${spent}.`)).toBeTruthy();
    expect(server.posts()[1]!.path).toBe(`${server.base}/spends`);
    expect(server.posts()[1]!.body).toEqual({ id: expect.any(String), version: 8, amountMinor: 10000, date: expect.stringMatching(DAY), note: null, expenseId: null, pooled: true });
    expect(screen.getByLabelText(`In the pot: ${R(690000)}`)).toBeTruthy();
    expect(people()[0]).toBe(`You: Put in ${R(470000)}, took out ${R(70000)}: ${R(400000)} net. Spent ${R(10000)} from it. Holds ${R(390000)} of the pot's money.`);
    expect(queue.has("alice")).toBe(false);
  });
});

describe("correcting an entry", () => {
  const REVIEW = "Review the reversal";
  const entry = (text: string) => screen.getByRole("radio", { name: `${text} · 5 Dec 2026` });
  const blocked = (text: string, reason: string) => screen.getByLabelText(`${text} · 5 Dec 2026. ${reason}`);
  const people = () => screen.queryAllByTestId("pot-person").map((e) => e.props.accessibilityLabel as string);
  const reversals = (server: Server) => server.state.activity.filter((e) => e.action === "reverse");

  /**
   * Alice keeps this pot, asking R 2000,00 of each person: R 1000,00 of hers, R 2000,00 of Bob's and R 500,00 of Cat's
   * in, and she spent R 300,00. In: 3500 - 300; to go: 12000 - 3500; her ask left: 2000 - 1000.
   */
  function kept() {
    const server = planServer(pot({ custody: "holder", holderId: ME, usedMinor: 320000, remainingMinor: 850000, askPerMemberMinor: 200000, askLeftMinor: 100000 }));
    server.state.members = [member(ME, "Alice"), member(BOB, "Bob"), member(CAT, "Cat")];
    const mine = event({ action: "deposit", actorId: ME, amountMinor: 100000, memberId: ME });
    server.state.activity = [
      event({ action: "spend", actorId: ME, amountMinor: 30000 }),
      event({ action: "deposit", actorId: CAT, amountMinor: 50000, memberId: ME }),
      event({ action: "deposit", actorId: BOB, amountMinor: 200000, memberId: ME }),
      mine,
    ];
    return { server, deposit: mine.id };
  }
  const HEADING = `Reverse the ${R(100000)} you added on 5 Dec 2026`;

  /** Opens the picker, picks `text` and opens its review. */
  async function correcting(text: string) {
    await fireEvent.press(screen.getByRole("button", { name: CORRECTION_NAME }));
    expect(await screen.findByRole("header", { name: CORRECTION_NAME })).toBeTruthy();
    await fireEvent.press(entry(text));
    await fireEvent.press(screen.getByRole("button", { name: REVIEW }));
    expect(await screen.findByRole("header", { name: "Check before saving" })).toBeTruthy();
  }

  test("the holder: only my own entries, picked, never assumed; the entry and the figures after confirmed first; one reversal by its ID; kept in the history as reversed", async () => {
    const { server, deposit } = kept();
    await mount(server);
    await opened(server, "Cape Town trip");
    await fireEvent.press(screen.getByRole("button", { name: CORRECTION_NAME }));
    expect(await screen.findByRole("header", { name: CORRECTION_NAME })).toBeTruthy();
    expect(screen.getByText(CORRECTION_MESSAGES.intro)).toBeTruthy();
    for (const text of [`You spent ${R(30000)} from it`, `You added ${R(100000)}`]) expect(entry(text)).not.toBeSelected();
    expect(screen.getAllByRole("radio")).toHaveLength(2); // Bob's and Cat's aren't mine to reverse
    await fireEvent.press(screen.getByRole("button", { name: REVIEW }));
    expect(await screen.findByText(CORRECTION_MESSAGES.pick)).toBeTruthy();
    expect(screen.queryByRole("header", { name: "Check before saving" })).toBeNull();

    await fireEvent.press(entry(`You added ${R(100000)}`));
    expect(entry(`You added ${R(100000)}`)).toBeSelected();
    await fireEvent.press(screen.getByRole("button", { name: REVIEW }));
    expect(await screen.findByRole("header", { name: "Check before saving" })).toBeTruthy();
    expect(screen.getByText(HEADING)).toBeTruthy();
    for (const line of [
      `On 5 Dec 2026 you recorded adding ${R(100000)} to Cape Town trip, which you hold.`,
      "It affects only you.",
      `Your money in goes from ${R(100000)} to ${R(0)}.`,
      `In the pot goes from ${R(320000)} to ${R(220000)}.`,
      `To go for the goal of ${R(1200000)} goes from ${R(850000)} to ${R(950000)}.`,
      `You will have ${R(200000)} of the ${R(200000)} asked still to put in.`,
      CORRECTION_MESSAGES.kept,
    ]) {
      expect(screen.getByText(line)).toBeTruthy();
    }
    expect(screen.getByRole("button", { name: `Confirm: ${HEADING}` })).toBeTruthy();
    expect(screen.getByText("Confirm the reversal")).toBeTruthy();
    expect(server.posts()).toHaveLength(0); // nothing goes on the review

    await fireEvent.press(confirmButton(HEADING));
    expect(await screen.findByText(`Saved: ${HEADING}.`)).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    const [call] = server.posts();
    expect(call!.path).toBe(`${server.base}/reversals`);
    expect(call!.body).toEqual({ id: expect.any(String), version: 7, entryId: deposit, note: null });
    expect(call!.headers.get("Idempotency-Key")).toBe(call!.body.id);
    // The ledger's figures straight away; the entry stays, marked reversed, with the reversal beside it.
    for (const fact of [`In the pot: ${R(220000)}`, `To go: ${R(950000)}`, `Your part left: ${R(200000)}`]) expect(screen.getByLabelText(fact)).toBeTruthy();
    expect(screen.getByLabelText(`You added ${R(100000)}, 5 Dec 2026, reversed`)).toBeTruthy();
    expect(screen.getByLabelText("You reversed an entry")).toBeTruthy();
    expect(people()[0]).toBe(`You: Spent ${R(30000)} from it. Holds the ${R(220000)} in the pot. ${R(200000)} of the ${R(200000)} asked still to put in.`);
    expect(queue.has("alice")).toBe(false); // a correction earns no reaction

    // Only the spend is left to reverse.
    await fireEvent.press(screen.getByRole("button", { name: CORRECTION_NAME }));
    expect(entry(`You spent ${R(30000)} from it`)).toBeTruthy();
    expect(screen.queryByRole("radio", { name: `You added ${R(100000)} · 5 Dec 2026` })).toBeNull();
  });

  test("an entry something later depends on: listed with what to reverse first, never offered; once that's reversed, it can be", async () => {
    const server = planServer(pot({ custody: "holder", holderId: ME, usedMinor: 2000, remainingMinor: 1190000 }));
    server.state.activity = [event({ action: "spend", actorId: ME, amountMinor: 8000 }), event({ action: "deposit", actorId: ME, amountMinor: 10000, memberId: ME })];
    await mount(server);
    await opened(server, "Cape Town trip");
    await fireEvent.press(screen.getByRole("button", { name: CORRECTION_NAME }));
    expect(screen.getByText(CORRECTION_MESSAGES.blockedHeading)).toBeTruthy();
    const reason = "Reversing it would leave less than nothing in the pot: money spent or given back since depends on it. Reverse that first.";
    expect(blocked(`You added ${R(10000)}`, reason)).toBeTruthy();
    expect(screen.queryByRole("radio", { name: `You added ${R(10000)} · 5 Dec 2026` })).toBeNull();

    await fireEvent.press(entry(`You spent ${R(8000)} from it`));
    await fireEvent.press(screen.getByRole("button", { name: REVIEW }));
    const heading = `Reverse the ${R(8000)} you spent on 5 Dec 2026`;
    expect(await screen.findByText(heading)).toBeTruthy();
    for (const line of [`On 5 Dec 2026 you recorded spending ${R(8000)} from the money you hold for Cape Town trip.`, `In the pot goes from ${R(2000)} to ${R(10000)}.`]) {
      expect(screen.getByText(line)).toBeTruthy();
    }
    await fireEvent.press(confirmButton(heading));
    expect(await screen.findByText(`Saved: ${heading}.`)).toBeTruthy();
    expect(screen.getByLabelText(`In the pot: ${R(10000)}`)).toBeTruthy();
    expect(screen.getByLabelText(`To go: ${R(1190000)}`)).toBeTruthy(); // a holder's spending never touched what's to go

    await fireEvent.press(screen.getByRole("button", { name: CORRECTION_NAME }));
    expect(entry(`You added ${R(10000)}`)).toBeTruthy();
    expect(screen.queryByText(CORRECTION_MESSAGES.blockedHeading)).toBeNull();
  });

  test("each person keeps their own: my withdrawal reversed back into what I hold; my contribution held back until then", async () => {
    const server = planServer(pot({ usedMinor: 330000, remainingMinor: 870000 }));
    server.state.activity = [
      event({ action: "withdraw", actorId: ME, amountMinor: 20000 }),
      event({ action: "contribute", actorId: BOB, amountMinor: 300000 }),
      event({ action: "contribute", actorId: ME, amountMinor: 50000 }),
    ];
    await mount(server);
    await opened(server, "Cape Town trip");
    await fireEvent.press(screen.getByRole("button", { name: CORRECTION_NAME }));
    expect(blocked(`You added ${R(50000)}`, "You've taken out or spent some of it since. Reverse that first.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));

    await correcting(`You took out ${R(20000)}`);
    const heading = `Reverse the ${R(20000)} you took out on 5 Dec 2026`;
    for (const line of [
      `On 5 Dec 2026 you recorded taking ${R(20000)} out of Cape Town trip.`, "It affects only you.",
      `What you hold goes from ${R(30000)} to ${R(50000)}.`, `In the pot goes from ${R(330000)} to ${R(350000)}.`,
      `To go for the goal of ${R(1200000)} goes from ${R(870000)} to ${R(850000)}.`, CORRECTION_MESSAGES.kept,
    ]) {
      expect(screen.getByText(line)).toBeTruthy();
    }
    await fireEvent.press(confirmButton(heading));
    expect(await screen.findByText(`Saved: ${heading}.`)).toBeTruthy();
    expect(server.posts()[0]!.body).toEqual({ id: expect.any(String), version: 7, entryId: server.state.activity[1]!.id, note: null });
    expect(screen.getByLabelText(`In the pot: ${R(350000)}`)).toBeTruthy();
    expect(people()[0]).toBe(`You: Put in ${R(50000)}. Holds ${R(50000)} of the pot's money.`);

    await fireEvent.press(screen.getByRole("button", { name: CORRECTION_NAME }));
    expect(entry(`You added ${R(50000)}`)).toBeTruthy();
  });

  test("a lost reply: only the very same reversal goes again, nothing else can start meanwhile, and it's reversed once", async () => {
    const { server, deposit } = kept();
    await mount(server);
    await opened(server, "Cape Town trip");
    await correcting(`You added ${R(100000)}`);
    server.state.loseNextReply = true; // it lands; the answer never comes
    await fireEvent.press(confirmButton(HEADING));
    expect(await screen.findByText(MESSAGES.uncertain)).toBeTruthy();
    expect(server.state.plan.usedMinor).toBe(220000);
    expect(screen.getByText(HEADING)).toBeTruthy(); // what goes again, as it was

    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByText("Your last one is waiting for an answer.")).toBeTruthy();
    for (const name of [CORRECTION_NAME, "Give money back", "Spend from the pot", "Add money", "Pledge"]) expect(screen.getByRole("button", { name })).toBeDisabled();

    await fireEvent.press(screen.getByRole("button", { name: "Check the one waiting for an answer" }));
    await fireEvent.press(screen.getByRole("button", { name: "Send the same again" }));
    expect(await screen.findByText(`Saved: ${HEADING}.`)).toBeTruthy();
    const [first, second] = server.posts();
    expect(server.posts()).toHaveLength(2);
    expect(second!.body).toEqual(first!.body);
    expect(second!.body.entryId).toBe(deposit);
    expect(second!.headers.get("Idempotency-Key")).toBe(first!.headers.get("Idempotency-Key"));
    expect(reversals(server)).toHaveLength(1); // reversed once
    expect(server.state.plan.usedMinor).toBe(220000);
    expect(screen.getByLabelText(`In the pot: ${R(220000)}`)).toBeTruthy();
    expect(screen.queryByText("Your last one is waiting for an answer.")).toBeNull();
  });

  test("the pot changed first: not saved, the new figures shown, and confirmed again against them as a new operation", async () => {
    const { server, deposit } = kept();
    await mount(server);
    await opened(server, "Cape Town trip");
    await correcting(`You added ${R(100000)}`);
    // Cat's pledge, with no live event about it yet.
    server.state.version = 8;
    server.state.plan = { ...server.state.plan, pledgedMinor: 10000 };
    server.state.activity.unshift(event({ action: "pledge", actorId: CAT, amountMinor: 10000 }));
    await fireEvent.press(confirmButton(HEADING));
    expect(await screen.findByText(MESSAGES.stale)).toBeTruthy();
    expect(await screen.findByLabelText(`Pledged, not yet in: ${R(10000)}`)).toBeTruthy();
    expect(entry(`You added ${R(100000)}`)).toBeSelected(); // the pick stays; only its review goes

    await fireEvent.press(screen.getByRole("button", { name: REVIEW }));
    await fireEvent.press(confirmButton(HEADING));
    expect(await screen.findByText(`Saved: ${HEADING}.`)).toBeTruthy();
    const [first, second] = server.posts();
    expect([first!.body.version, second!.body.version]).toEqual([7, 8]);
    expect([first!.body.entryId, second!.body.entryId]).toEqual([deposit, deposit]);
    expect(second!.body.id).not.toBe(first!.body.id);
    expect(reversals(server)).toHaveLength(1);
  });

  test("the ledger knows of spending the screen doesn't: its reason, nothing kept, and the history read again shows what depends on it", async () => {
    const server = planServer(pot({ custody: "holder", holderId: ME, usedMinor: 10000, remainingMinor: 1190000 }));
    server.state.activity = [event({ action: "deposit", actorId: ME, amountMinor: 10000, memberId: ME })];
    await mount(server);
    await opened(server, "Cape Town trip");
    // Spending at the same version, so nothing on screen knows yet.
    server.state.activity.unshift(event({ action: "spend", actorId: ME, amountMinor: 8000 }));
    server.state.plan.usedMinor = 2000;
    await correcting(`You added ${R(10000)}`);
    await fireEvent.press(confirmButton(`Reverse the ${R(10000)} you added on 5 Dec 2026`));
    expect(await screen.findByText("Reverse dependent transactions first.")).toBeTruthy();
    expect(await screen.findByText(CORRECTION_MESSAGES.blockedHeading)).toBeTruthy();
    expect(entry(`You spent ${R(8000)} from it`)).toBeTruthy();
    expect(screen.queryByRole("radio", { name: `You added ${R(10000)} · 5 Dec 2026` })).toBeNull();
    expect(screen.queryByText("Your last one is waiting for an answer.")).toBeNull();
    expect(server.posts()).toHaveLength(1);
    expect(reversals(server)).toHaveLength(0);
    expect(server.state.plan.usedMinor).toBe(2000);
  });

  test("offline: nothing is sent, and nothing new starts", async () => {
    const { server } = kept();
    await mount(server);
    await opened(server, "Cape Town trip");
    await correcting(`You added ${R(100000)}`);
    await connection(false);
    await fireEvent.press(confirmButton(HEADING));
    expect(await screen.findByText(MESSAGES.offline)).toBeTruthy();
    expect(server.posts()).toHaveLength(0);
    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: CORRECTION_NAME })).toBeDisabled();
    expect(screen.getByText(MESSAGES.offline)).toBeTruthy();
  });

  test.each([
    ["a closed pot", () => {
      const server = planServer(pot({ closed: true, usedMinor: 0, remainingMinor: 1200000 }));
      server.state.activity = [event({ action: "withdraw", amountMinor: 1000 }), event({ amountMinor: 1000 })];
      return server;
    }, false],
    ["a pot whose history doesn't add up to its figures", () => {
      const server = planServer(pot());
      server.state.activity = [event({ amountMinor: 1000 })];
      return server;
    }, true],
    ["a pot with only someone else's entries", () => {
      const server = planServer(pot({ custody: "holder", holderId: BOB, usedMinor: 1000, remainingMinor: 1199000 }));
      server.state.activity = [event({ action: "deposit", actorId: BOB, amountMinor: 1000, memberId: BOB })];
      return server;
    }, false],
  ])("%s: nothing to correct", async (_, make, said) => {
    const server = make();
    await mount(server);
    await opened(server, "Cape Town trip");
    expect(screen.queryByRole("button", { name: CORRECTION_NAME })).toBeNull();
    expect(screen.queryByText(CORRECTION_MESSAGES.withheld) !== null).toBe(said);
  });
});

describe("a household's bill, split by shares", () => {
  const preview = (lines: string[]) => screen.getByLabelText(`Each person's part: ${lines.join(". ")}.`);

  /** A household's bill, open on the payment form with `amount` typed and split by shares picked. */
  async function splitting(amount: string) {
    const server = planServer(bill(), { kind: "household" });
    await mount(server);
    await opened(server, "Electricity");
    await fireEvent.press(screen.getByRole("button", { name: "Record a payment" }));
    await fireEvent.changeText(screen.getByLabelText("Amount paid"), amount);
    await fireEvent.press(screen.getByRole("radio", { name: "Split by shares" }));
    return server;
  }

  test("the household's default: split by shares, everyone at 1; unequal shares with odd cents are previewed exactly, then sent exactly so once confirmed", async () => {
    const server = planServer(bill(), { kind: "household" });
    await mount(server);
    await opened(server, "Electricity");
    await fireEvent.press(screen.getByRole("button", { name: "Record a payment" }));
    expect(screen.getByRole("radio", { name: "Split by shares" })).toBeSelected();
    expect(screen.getByRole("radio", { name: "Just me" })).not.toBeSelected();
    expect(screen.getByRole("radio", { name: "Household money" })).not.toBeSelected();
    expect(screen.queryByRole("radio", { name: "Split equally" })).toBeNull();
    expect(screen.queryByLabelText(/^Each person's part/)).toBeNull(); // nothing to preview before there's an amount

    await fireEvent.changeText(screen.getByLabelText("Amount paid"), "100,01");
    expect(screen.getByLabelText("Shares for you").props.value).toBe("1");
    expect(screen.getByLabelText("Shares for Bob").props.value).toBe("1");
    expect(preview([`You: ${R(5001)} · 1 share`, `Bob: ${R(5000)} · 1 share`])).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Shares for Bob"), "2");
    expect(preview([`You: ${R(3334)} · 1 share`, `Bob: ${R(6667)} · 2 shares`])).toBeTruthy();
    expect(server.posts()).toHaveLength(0);

    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    const heading = `Pay ${R(10001)} towards Electricity`;
    expect(await screen.findByText(heading)).toBeTruthy();
    for (const line of [`${R(113999)} will be left to pay.`, "Recorded as an expense you paid, split by shares between you and Bob.", "Bob owes you their share.",
      `You: ${R(3334)} · 1 share`, `Bob: ${R(6667)} · 2 shares`]) {
      expect(screen.getByText(line)).toBeTruthy();
    }
    expect(server.posts()).toHaveLength(0); // nothing goes on the review
    expect(queue.has("alice")).toBe(false);

    await fireEvent.press(confirmButton(heading));
    expect(await screen.findByText(`Saved: ${heading}.`)).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    const [call] = server.posts();
    expect(call!.path).toBe(`${server.base}/payments`);
    expect(call!.body).toEqual({
      id: expect.any(String), version: 7, amountMinor: 10001, date: expect.stringMatching(DAY), note: null, expenseId: null, pooled: false,
      weights: { [ME]: 1, [BOB]: 2 },
    });
    expect(call!.headers.get("Idempotency-Key")).toBe(call!.body.id);
    expect(headline(`Electricity, Unpaid, ${R(113999)} left to pay`)).toBeTruthy();
  });

  test("shares that aren't whole numbers from 1 to 1000, or an amount not yet usable: no preview, no review, nothing sent", async () => {
    const server = await splitting("10");
    for (const typed of ["0", "", "1001", "1.5", "abc", "-1"]) {
      await fireEvent.changeText(screen.getByLabelText("Shares for Bob"), typed);
      expect(screen.queryByLabelText(/^Each person's part/)).toBeNull();
      await fireEvent.press(screen.getByRole("button", { name: "Review" }));
      expect(await screen.findByText(MESSAGES.shares)).toBeTruthy();
      expect(screen.queryByRole("header", { name: "Check before saving" })).toBeNull();
    }
    await fireEvent.changeText(screen.getByLabelText("Shares for Bob"), "3");
    expect(preview([`You: ${R(250)} · 1 share`, `Bob: ${R(750)} · 3 shares`])).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Amount paid"), "");
    expect(screen.queryByLabelText(/^Each person's part/)).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(MESSAGES.amount)).toBeTruthy();
    expect(server.posts()).toHaveLength(0);
    expect(queue.has("alice")).toBe(false);
  });

  test("changing the shares after a review drops it: only the new figures can be confirmed, and only they are sent", async () => {
    const server = await splitting("10");
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    const heading = `Pay ${R(1000)} towards Electricity`;
    expect(await screen.findByText(`Bob: ${R(500)} · 1 share`)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    expect(screen.queryByRole("button", { name: `Confirm: ${heading}` })).toBeNull();
    expect(screen.getByLabelText("Shares for Bob").props.value).toBe("1"); // the form as it was left

    await fireEvent.changeText(screen.getByLabelText("Shares for Bob"), "3");
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(`Bob: ${R(750)} · 3 shares`)).toBeTruthy();
    expect(screen.getByText(`You: ${R(250)} · 1 share`)).toBeTruthy();
    expect(screen.queryByText(`Bob: ${R(500)} · 1 share`)).toBeNull();
    expect(server.posts()).toHaveLength(0);
    await fireEvent.press(confirmButton(heading));
    expect(await screen.findByText(`Saved: ${heading}.`)).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    expect(server.posts()[0]!.body).toMatchObject({ amountMinor: 1000, pooled: false, weights: { [ME]: 1, [BOB]: 3 } });
  });

  test("someone joins between the review and the confirm: not sent; they start at 1 share and it's confirmed again", async () => {
    const server = await splitting("10");
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    const heading = `Pay ${R(1000)} towards Electricity`;
    expect(await screen.findByText(`Bob: ${R(500)} · 1 share`)).toBeTruthy();
    // The group changed but the plan didn't: the same version, read again.
    server.state.members.push(member(CAT, "Cat"));
    await act(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh());
    await fireEvent.press(confirmButton(heading));
    expect(await screen.findByText(MESSAGES.stale)).toBeTruthy();
    expect(server.posts()).toHaveLength(0);

    expect(await screen.findByLabelText("Shares for Cat")).toBeTruthy();
    expect(screen.getByLabelText("Shares for Cat").props.value).toBe("1");
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(`Cat: ${R(333)} · 1 share`)).toBeTruthy();
    expect(screen.getByText("Bob and Cat each owe you their share.")).toBeTruthy();
    await fireEvent.press(confirmButton(heading));
    expect(await screen.findByText(`Saved: ${heading}.`)).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    expect(server.posts()[0]!.body.weights).toEqual({ [ME]: 1, [BOB]: 1, [CAT]: 1 });
  });

  test("just me in a household stays the payer's alone, whatever shares were typed: no split and nobody owing", async () => {
    const server = await splitting("200");
    await fireEvent.changeText(screen.getByLabelText("Shares for Bob"), "4");
    await fireEvent.press(screen.getByRole("radio", { name: "Just me" }));
    expect(screen.queryByLabelText("Shares for Bob")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText("Recorded as an expense you paid, for you alone. Nobody owes anything.")).toBeTruthy();
    expect(screen.queryByText(/ · \d+ shares?$/)).toBeNull();
    await fireEvent.press(confirmButton(`Pay ${R(20000)} towards Electricity`));
    expect(await screen.findByText(`Saved: Pay ${R(20000)} towards Electricity.`)).toBeTruthy();
    expect(server.posts()[0]!.body).toMatchObject({ amountMinor: 20000, pooled: false, weights: null, expenseId: null });
  });
});

describe("a new payment starts as the group's defaults", () => {
  test.each([["standard"], ["household"]])("alone in a %s group: the payer's own, nothing split and nobody owing", async (kind) => {
    const server = planServer(bill(), { kind });
    server.state.members = [member(ME, "Alice")];
    await mount(server);
    await opened(server, "Electricity");
    await fireEvent.press(screen.getByRole("button", { name: "Record a payment" }));
    expect(screen.getByRole("radio", { name: "Just me" })).toBeSelected();
    expect(screen.queryByLabelText(/^Shares for /)).toBeNull();
    await fireEvent.changeText(screen.getByLabelText("Amount paid"), "200");
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText("Recorded as an expense you paid, for you alone. Nobody owes anything.")).toBeTruthy();
    expect(server.posts()).toHaveLength(0);
  });

  test("never sent without its review: going back and picking Just me sends no split", async () => {
    const server = planServer(bill());
    await mount(server);
    await opened(server, "Electricity");
    await reviewing("Record a payment", "Amount paid", "200");
    expect(screen.getByText("Bob owes you their share.")).toBeTruthy();
    expect(server.posts()).toHaveLength(0);
    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    await fireEvent.press(screen.getByRole("radio", { name: "Just me" }));
    expect(screen.getByRole("radio", { name: "Split equally" })).not.toBeSelected();
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    await fireEvent.press(await screen.findByRole("button", { name: `Confirm: Pay ${R(20000)} towards Electricity` }));
    expect(await screen.findByText(`Saved: Pay ${R(20000)} towards Electricity.`)).toBeTruthy();
    expect(server.posts().map((c) => c.body)).toEqual([expect.objectContaining({ amountMinor: 20000, pooled: false, weights: null })]);
  });

  test("a lost reply to the default split: only the very same split goes again, and it's paid once", async () => {
    const server = planServer(bill());
    await mount(server);
    await opened(server, "Electricity");
    server.state.loseNextReply = true;
    await reviewing("Record a payment", "Amount paid", "200");
    await fireEvent.press(confirmButton(`Pay ${R(20000)} towards Electricity`));
    expect(await screen.findByText(MESSAGES.uncertain)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Send the same again" }));
    expect(await screen.findByText(`Saved: Pay ${R(20000)} towards Electricity.`)).toBeTruthy();
    const [first, second] = server.posts();
    expect(server.posts()).toHaveLength(2);
    expect(second!.body).toEqual(first!.body);
    expect(first!.body.weights).toEqual({ [ME]: 1, [BOB]: 1 });
    expect(second!.headers.get("Idempotency-Key")).toBe(first!.headers.get("Idempotency-Key"));
    expect(server.state.plan.usedMinor).toBe(20000); // paid once
  });

  test("Bob leaves a household between the review and the confirm: nothing sent; confirmed again, nobody else owes", async () => {
    const server = planServer(bill(), { kind: "household" });
    await mount(server);
    await opened(server, "Electricity");
    await reviewing("Record a payment", "Amount paid", "100,01");
    expect(screen.getByText(`Bob: ${R(5000)} · 1 share`)).toBeTruthy();
    server.state.members = [member(ME, "Alice")];
    await act(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh());
    await fireEvent.press(confirmButton(`Pay ${R(10001)} towards Electricity`));
    expect(await screen.findByText(MESSAGES.stale)).toBeTruthy();
    expect(server.posts()).toHaveLength(0);
    expect(screen.queryByLabelText("Shares for Bob")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText("Nobody else is in the group, so nobody owes anything.")).toBeTruthy();
    await fireEvent.press(confirmButton(`Pay ${R(10001)} towards Electricity`));
    expect(await screen.findByText(`Saved: Pay ${R(10001)} towards Electricity.`)).toBeTruthy();
    expect(server.posts().map((c) => c.body.weights)).toEqual([{ [ME]: 1 }]);
  });
});

describe("when it isn't saved", () => {
  test("the plan changed first: not saved, the new figures shown, and confirming again is a new operation", async () => {
    const server = planServer(pot());
    await mount(server);
    await opened(server, "Cape Town trip");
    await reviewing("Add money", "Amount to add", "10");
    // Someone else's contribution, with no live event about it yet.
    server.state.version = 8;
    server.state.plan = { ...server.state.plan, usedMinor: 800000, remainingMinor: 400000 };
    await fireEvent.press(confirmButton(`Add ${R(1000)} to Cape Town trip`));
    expect(await screen.findByText(MESSAGES.stale)).toBeTruthy();
    expect(await screen.findByLabelText(`Cape Town trip, Open, ${R(800000)} of ${R(1200000)}, 66% funded`)).toBeTruthy();
    expect(queue.has("alice")).toBe(false);

    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(`The pot will have ${R(801000)} of ${R(1200000)}.`)).toBeTruthy();
    await fireEvent.press(confirmButton(`Add ${R(1000)} to Cape Town trip`));
    expect(await screen.findByText(`Saved: Add ${R(1000)} to Cape Town trip.`)).toBeTruthy();
    expect(server.posts()).toHaveLength(2);
    const [first, second] = server.posts();
    expect([first!.body.version, second!.body.version]).toEqual([7, 8]);
    expect(second!.body.id).not.toBe(first!.body.id);
    expect(server.state.plan.usedMinor).toBe(801000);
    expect(queue.take("alice")).toMatchObject({ kind: "pencil", id: second!.body.id });
    expect(queue.take("alice")).toBeNull();
  });

  test("refused by the ledger: its reason, back on the form, nothing kept or signalled", async () => {
    const server = planServer(bill());
    server.state.refuseNext = { status: 400, body: { title: "validation_failed", code: "validation_failed", detail: "This payment exceeds the unpaid bill." } };
    await mount(server);
    await opened(server, "Electricity");
    await reviewing("Record a payment", "Amount paid", "200");
    await fireEvent.press(confirmButton(`Pay ${R(20000)} towards Electricity`));
    expect(await screen.findByText("This payment exceeds the unpaid bill.")).toBeTruthy();
    expect(screen.getByLabelText("Amount paid")).toBeTruthy();
    expect(screen.queryByText("Your last one is waiting for an answer.")).toBeNull();
    expect(server.state.plan.usedMinor).toBe(0);
    expect(queue.has("alice")).toBe(false);
  });

  test("removed from the group meanwhile: the plan is gone and nothing is signalled", async () => {
    const server = planServer(pot());
    await mount(server);
    await opened(server, "Cape Town trip");
    await reviewing("Add money", "Amount to add", "10");
    server.state.member = false;
    await fireEvent.press(confirmButton(`Add ${R(1000)} to Cape Town trip`));
    expect(await screen.findByText(MESSAGES.gone)).toBeTruthy();
    expect(screen.queryByRole("header", { name: "Cape Town trip" })).toBeNull();
    expect(server.state.plan.usedMinor).toBe(720000);
    expect(queue.has("alice")).toBe(false);
  });

  test("offline: nothing new is sent or started; back online it can be", async () => {
    const server = planServer(pot());
    await mount(server);
    await opened(server, "Cape Town trip");
    await reviewing("Add money", "Amount to add", "10");
    await connection(false);
    await fireEvent.press(confirmButton(`Add ${R(1000)} to Cape Town trip`));
    expect(await screen.findByText(MESSAGES.offline)).toBeTruthy();
    expect(server.posts()).toHaveLength(0);

    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Add money" })).toBeDisabled();
    expect(screen.getByText(MESSAGES.offline)).toBeTruthy();

    await connection(true);
    await waitFor(() => expect(screen.getByRole("button", { name: "Add money" })).not.toBeDisabled());
    expect(screen.queryByText(MESSAGES.offline)).toBeNull();
    expect(server.posts()).toHaveLength(0);
    expect(queue.has("alice")).toBe(false);
  });
});

describe("claiming and releasing a bill", () => {
  const PLANNING = `/groups/${G}/planning`;
  const claimBody = (id: string, action: string, version = 7) => ({
    id, version, month: "2026-12", action, itemId: BILL, amountMinor: 0, monthly: false, estimated: false, pooled: false,
  });

  /** Opens `kind`'s review on the bill on screen. */
  async function reviewingClaim(button: string) {
    await fireEvent.press(screen.getByRole("button", { name: button }));
    expect(await screen.findByRole("header", { name: "Check before saving" })).toBeTruthy();
  }

  test("I'll handle it: confirmed first, saying it pays nothing; one planning command keyed by its operation ID; the bill read again", async () => {
    const server = planServer(bill());
    await mount(server);
    await opened(server, "Electricity");
    expect(screen.getByLabelText("Claimed by: Nobody yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Record a payment" })).toBeTruthy(); // paying is still there
    await reviewingClaim("I'll handle it");
    for (const line of ["You'll handle Electricity", "Everyone in the group will see you're handling it.",
      "Claiming doesn't pay it. Nothing is paid or recorded, and nobody owes anything.", "Record a payment once it's paid."]) {
      expect(screen.getByText(line)).toBeTruthy();
    }
    expect(server.posts()).toHaveLength(0); // nothing goes on the review

    await fireEvent.press(screen.getByRole("button", { name: "Confirm: You'll handle Electricity" }));
    expect(await screen.findByText("Saved: You'll handle Electricity.")).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    const [call] = server.posts();
    expect(call!.path).toBe(PLANNING);
    expect(call!.body).toEqual(claimBody(call!.body.id, "claim"));
    expect(call!.headers.get("Idempotency-Key")).toBe(call!.body.id);
    // The ledger's own details, read again: claimed, nothing paid.
    expect(await screen.findByLabelText("Claimed by: You")).toBeTruthy();
    expect(server.planGets()).toBe(3);
    expect(screen.getByLabelText(`Paid so far: ${R(0)}`)).toBeTruthy();
    expect(server.state.plan.usedMinor).toBe(0);
    expect(screen.getByRole("button", { name: "Release the claim" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "I'll handle it" })).toBeNull();
    expect(queue.has("alice")).toBe(false); // a claim moves no money
  });

  test("releasing your own claim: confirmed, one release, and nobody claims it after", async () => {
    const server = planServer(bill({ claimedBy: ME }));
    await mount(server);
    await opened(server, "Electricity");
    await reviewingClaim("Release the claim");
    expect(screen.getByText("Release your claim on Electricity")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Confirm: Release your claim on Electricity" }));
    expect(await screen.findByText("Saved: Release your claim on Electricity.")).toBeTruthy();
    const [call] = server.posts();
    expect(call!.path).toBe(PLANNING);
    expect(call!.body).toEqual(claimBody(call!.body.id, "release"));
    expect(await screen.findByLabelText("Claimed by: Nobody yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "I'll handle it" })).toBeTruthy();
  });

  test("someone else's claim: nothing to release for a member who doesn't coordinate", async () => {
    await mount(planServer(bill({ claimedBy: BOB })));
    expect(await screen.findByLabelText("Claimed by: Bob")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Release the claim" })).toBeNull();
    expect(screen.queryByRole("button", { name: "I'll handle it" })).toBeNull();
    expect(screen.getByRole("button", { name: "Record a payment" })).toBeTruthy();
  });

  test("the household's coordinator may release someone else's claim, saying whose", async () => {
    const server = planServer(bill({ claimedBy: BOB }), { kind: "household" }); // Alice coordinates
    await mount(server);
    await opened(server, "Electricity");
    await reviewingClaim("Release the claim");
    expect(screen.getByText("Release Bob's claim on Electricity")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Confirm: Release Bob's claim on Electricity" }));
    expect(await screen.findByLabelText("Claimed by: Nobody yet")).toBeTruthy();
    expect(server.posts().map((c) => c.body.action)).toEqual(["release"]);
  });

  test("a paid bill offers no claim, only its invoices", async () => {
    await mount(planServer(bill({ usedMinor: 124000, remainingMinor: 0, closed: true })));
    expect(await screen.findByLabelText(`Electricity, Paid, ${R(124000)} paid`)).toBeTruthy();
    expect(screen.getAllByRole("button")).toEqual([screen.getByRole("button", { name: "Invoices" })]);
  });

  test("a pot offers no claim", async () => {
    await mount(planServer(pot()));
    expect(await screen.findByRole("header", { name: "Cape Town trip" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "I'll handle it" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Release the claim" })).toBeNull();
  });

  test("a lost reply: only the very same claim goes again, nothing else can start meanwhile, and it's saved once", async () => {
    const server = planServer(bill());
    await mount(server);
    await opened(server, "Electricity");
    await reviewingClaim("I'll handle it");
    server.state.loseNextReply = true; // it lands; the answer never comes
    await fireEvent.press(screen.getByRole("button", { name: "Confirm: You'll handle Electricity" }));
    expect(await screen.findByText(CLAIM_MESSAGES.uncertain)).toBeTruthy();
    expect(screen.queryByText(/^Saved: /)).toBeNull();
    expect(screen.getByText("You'll handle Electricity")).toBeTruthy(); // what goes again, as it was

    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByText("Your claim change is waiting for an answer.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Record a payment" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "I'll handle it" })).toBeDisabled();

    await fireEvent.press(screen.getByRole("button", { name: "Check the claim change waiting for an answer" }));
    await fireEvent.press(screen.getByRole("button", { name: "Send the same again" }));
    expect(await screen.findByText("Saved: You'll handle Electricity.")).toBeTruthy();
    const [first, second] = server.posts();
    expect(server.posts()).toHaveLength(2);
    expect(second!.body).toEqual(first!.body);
    expect(second!.headers.get("Idempotency-Key")).toBe(first!.headers.get("Idempotency-Key"));
    expect(server.state.activity.filter((e) => e.action === "claim")).toHaveLength(1); // saved once
    expect(await screen.findByLabelText("Claimed by: You")).toBeTruthy();
    expect(screen.queryByText("Your claim change is waiting for an answer.")).toBeNull();
  });

  test("a second tap while it's out sends nothing more", async () => {
    const server = planServer(bill());
    await mount(server);
    await opened(server, "Electricity");
    await reviewingClaim("I'll handle it");
    let release!: () => void;
    server.state.holdWrites = new Promise<void>((r) => (release = r));
    const confirm = screen.getByRole("button", { name: "Confirm: You'll handle Electricity" });
    await fireEvent.press(confirm);
    await fireEvent.press(confirm);
    await act(async () => release());
    expect(await screen.findByText("Saved: You'll handle Electricity.")).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
  });

  test("the bill changed on screen since the review: nothing sent, confirmed again against the new one", async () => {
    const server = planServer(bill());
    await mount(server);
    await opened(server, "Electricity");
    await reviewingClaim("I'll handle it");
    server.state.version = 8;
    await act(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh());
    await fireEvent.press(screen.getByRole("button", { name: "Confirm: You'll handle Electricity" }));
    expect(await screen.findByText(CLAIM_MESSAGES.stale)).toBeTruthy();
    expect(server.posts()).toHaveLength(0);

    await reviewingClaim("I'll handle it");
    await fireEvent.press(screen.getByRole("button", { name: "Confirm: You'll handle Electricity" }));
    expect(await screen.findByText("Saved: You'll handle Electricity.")).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    expect(server.posts()[0]!.body.version).toBe(8);
  });

  test("someone else claimed it first: not saved, and the bill shows who did", async () => {
    const server = planServer(bill());
    await mount(server);
    await opened(server, "Electricity");
    await reviewingClaim("I'll handle it");
    // Bob's claim, with no live event about it yet.
    server.state.version = 8;
    server.state.plan = { ...server.state.plan, claimedBy: BOB };
    await fireEvent.press(screen.getByRole("button", { name: "Confirm: You'll handle Electricity" }));
    expect(await screen.findByText(CLAIM_MESSAGES.stale)).toBeTruthy();
    expect(await screen.findByLabelText("Claimed by: Bob")).toBeTruthy();
    expect(screen.queryByText(/^Saved: /)).toBeNull();
    expect(screen.queryByRole("button", { name: "I'll handle it" })).toBeNull();
    expect(screen.queryByText("Your claim change is waiting for an answer.")).toBeNull();
    expect(server.posts()).toHaveLength(1);
  });

  test("refused by the ledger: its reason, nothing kept, the bill read again", async () => {
    const server = planServer(bill());
    server.state.refuseNext = { status: 400, body: { title: "validation_failed", code: "validation_failed", detail: "This bill is paid or already claimed." } };
    await mount(server);
    await opened(server, "Electricity");
    await reviewingClaim("I'll handle it");
    await fireEvent.press(screen.getByRole("button", { name: "Confirm: You'll handle Electricity" }));
    expect(await screen.findByText("This bill is paid or already claimed.")).toBeTruthy();
    await waitFor(() => expect(server.planGets()).toBe(3));
    expect(screen.queryByText("Your claim change is waiting for an answer.")).toBeNull();
    expect(screen.getByLabelText("Claimed by: Nobody yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "I'll handle it" })).not.toBeDisabled();
  });

  test("removed from the group meanwhile: the bill is gone", async () => {
    const server = planServer(bill());
    await mount(server);
    await opened(server, "Electricity");
    await reviewingClaim("I'll handle it");
    server.state.member = false;
    await fireEvent.press(screen.getByRole("button", { name: "Confirm: You'll handle Electricity" }));
    expect(await screen.findByText(MESSAGES.gone)).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  test("offline: nothing is sent or started; back online it can be", async () => {
    const server = planServer(bill());
    await mount(server);
    await opened(server, "Electricity");
    await reviewingClaim("I'll handle it");
    await connection(false);
    await fireEvent.press(screen.getByRole("button", { name: "Confirm: You'll handle Electricity" }));
    expect(await screen.findByText(CLAIM_MESSAGES.offline)).toBeTruthy();
    expect(server.posts()).toHaveLength(0);

    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("button", { name: "I'll handle it" })).toBeDisabled();
    expect(screen.getAllByText(CLAIM_MESSAGES.offline).length).toBeGreaterThan(0);
    await connection(true);
    await waitFor(() => expect(screen.getByRole("button", { name: "I'll handle it" })).not.toBeDisabled());
    expect(server.posts()).toHaveLength(0);
  });

  test("another account signs in while it's out: its answer shows nowhere", async () => {
    const server = planServer(bill());
    const { switchTo } = await mount(server);
    await opened(server, "Electricity");
    await reviewingClaim("I'll handle it");
    let release!: () => void;
    server.state.holdWrites = new Promise<void>((r) => (release = r));
    await fireEvent.press(screen.getByRole("button", { name: "Confirm: You'll handle Electricity" }));
    await waitFor(() => expect(server.posts()).toHaveLength(1));

    await switchTo("bob");
    expect(await screen.findByRole("button", { name: "Record a payment" })).toBeTruthy();
    await act(async () => release());
    await waitFor(() => expect(server.state.answered).toBeGreaterThan(0));
    await act(() => new Promise<void>((r) => setTimeout(r, 0)));
    expect(screen.queryByText(/^Saved: /)).toBeNull();
    expect(screen.queryByText("Your claim change is waiting for an answer.")).toBeNull();
    expect(server.posts()).toHaveLength(1);
  });
});

describe("confirming an estimated bill's total", () => {
  const PLANNING = `/groups/${G}/planning`;
  const TOTAL = "Confirm the total";
  /** Electricity, estimated at R 1 240,00 with R 400,00 paid, claimed by Alice. */
  const estimate = (over: Partial<PlanResource> = {}) => bill({ estimated: true, claimedBy: ME, usedMinor: 40000, remainingMinor: 84000, ...over });
  const finaliseBody = (id: string, amountMinor: number, version = 7) => ({
    id, version, month: "2026-12", action: "finalise", itemId: BILL, amountMinor, monthly: false, estimated: false, pooled: false,
  });

  /** Opens the total's form, types `typed` and opens its review. */
  async function reviewingTotal(typed: string) {
    await fireEvent.press(screen.getByRole("button", { name: TOTAL }));
    expect(await screen.findByRole("header", { name: TOTAL })).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Final total"), typed);
    await fireEvent.press(screen.getByRole("button", { name: "Review the total" }));
    expect(await screen.findByRole("header", { name: "Check before saving" })).toBeTruthy();
  }
  const heading = (minor: number) => `Electricity's total is ${R(minor)}`;

  test("the claimant: old against final, paid and left confirmed first; one finalise keyed by its operation ID; saved only once the ledger shows it, then read again", async () => {
    const server = planServer(estimate());
    await mount(server);
    await opened(server, "Electricity");
    expect(screen.getByLabelText(`Estimated bill: ${R(124000)}`)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: TOTAL }));
    expect(screen.getByText(`The estimate was ${R(124000)} and ${R(40000)} is paid so far. Enter the bill's actual total: at least what's paid.`)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    await reviewingTotal("1312,40");
    for (const line of [heading(131240), `Estimated: ${R(124000)}`, `Final total: ${R(131240)}`, `Paid so far: ${R(40000)}`, `Left to pay: ${R(91240)}`,
      `${R(91240)} will be left to pay.`, "It stops being an estimate: payments can't go past the total after this.",
      "Nothing is paid or recorded, and nobody owes anything. Payments already recorded stay."]) {
      expect(screen.getByText(line)).toBeTruthy();
    }
    expect(server.posts()).toHaveLength(0); // nothing goes on the review

    await fireEvent.press(screen.getByRole("button", { name: `Confirm: ${heading(131240)}` }));
    expect(await screen.findByText(`Saved: ${heading(131240)}.`)).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    const [call] = server.posts();
    expect(call!.path).toBe(PLANNING);
    expect(call!.body).toEqual(finaliseBody(call!.body.id, 131240));
    expect(call!.headers.get("Idempotency-Key")).toBe(call!.body.id);
    // The ledger's own details, read again: an exact bill now, payments as they were, the claim kept.
    expect(await screen.findByLabelText(`Bill: ${R(131240)}`)).toBeTruthy();
    await waitFor(() => expect(server.planGets()).toBe(3));
    for (const fact of [`Paid so far: ${R(40000)}`, `Left to pay: ${R(91240)}`, "Claimed by: You"]) expect(screen.getByLabelText(fact)).toBeTruthy();
    expect(headline(`Electricity, Unpaid, ${R(91240)} left to pay`)).toBeTruthy();
    expect(screen.queryByText("This bill is an estimate: payments can go past it until its total is confirmed.")).toBeNull();
    expect(screen.queryByRole("button", { name: TOTAL })).toBeNull();
    expect(screen.getByRole("button", { name: "Record a payment" })).toBeTruthy();
    expect(queue.has("alice")).toBe(false); // no money moved
  });

  test("the household's coordinator, on Bob's claim: a total of exactly what's paid marks it paid", async () => {
    const server = planServer(estimate({ claimedBy: BOB }), { kind: "household" }); // Alice coordinates
    await mount(server);
    await opened(server, "Electricity");
    await reviewingTotal("400");
    expect(screen.getByText("That's all paid already, so the bill is marked paid.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: `Confirm: ${heading(40000)}` }));
    expect(await screen.findByLabelText(`Electricity, Paid, ${R(40000)} paid`)).toBeTruthy();
    expect(server.posts().map((c) => c.body.action)).toEqual(["finalise"]);
    expect(server.state.plan.claimedBy).toBe(BOB);
  });

  test.each([["Bob's claim", BOB], ["nobody's claim", null]])("never inferred: %s isn't offered to a member who doesn't coordinate", async (_, claimedBy) => {
    await mount(planServer(estimate({ claimedBy })));
    expect(await screen.findByRole("header", { name: "Electricity" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: TOTAL })).toBeNull();
    expect(screen.getByRole("button", { name: "Record a payment" })).toBeTruthy();
  });

  test.each([["no due date", null], ["an impossible due date", "2099-02-30"]])("a monthly estimate with %s isn't offered, and says why", async (_, dueOn) => {
    await mount(planServer(estimate({ monthly: true, dueOn })));
    expect(await screen.findByText(FINALISE_MESSAGES.monthly)).toBeTruthy();
    expect(screen.getByLabelText("Repeats: Every month")).toBeTruthy();
    expect(screen.queryByRole("button", { name: TOTAL })).toBeNull();
    expect(screen.getByRole("button", { name: "Record a payment" })).toBeTruthy();
  });

  test("an exact bill has no total to confirm", async () => {
    await mount(planServer(bill({ claimedBy: ME })));
    expect(await screen.findByRole("header", { name: "Electricity" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: TOTAL })).toBeNull();
    expect(screen.queryByText(FINALISE_MESSAGES.monthly)).toBeNull();
  });

  test("a total under what's paid, or none, is refused before any review or request", async () => {
    const server = planServer(estimate());
    await mount(server);
    await opened(server, "Electricity");
    await fireEvent.press(screen.getByRole("button", { name: TOTAL }));
    await fireEvent.changeText(screen.getByLabelText("Final total"), "399,99");
    await fireEvent.press(screen.getByRole("button", { name: "Review the total" }));
    expect(await screen.findByText(`${R(40000)} is paid already. Confirm a total of at least that.`)).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Final total"), "0");
    await fireEvent.press(screen.getByRole("button", { name: "Review the total" }));
    expect(await screen.findByText(FINALISE_MESSAGES.amount)).toBeTruthy();
    expect(screen.queryByRole("header", { name: "Check before saving" })).toBeNull();
    expect(server.posts()).toHaveLength(0);
  });

  test("a lost reply: only the very same total goes again with its operation ID, nothing else can start meanwhile, and it's saved once", async () => {
    const server = planServer(estimate());
    await mount(server);
    await opened(server, "Electricity");
    await reviewingTotal("1300");
    server.state.loseNextReply = true; // it lands; the answer never comes
    await fireEvent.press(screen.getByRole("button", { name: `Confirm: ${heading(130000)}` }));
    expect(await screen.findByText(FINALISE_MESSAGES.uncertain)).toBeTruthy();
    expect(screen.queryByText(/^Saved: /)).toBeNull();
    expect(screen.getByText(heading(130000))).toBeTruthy(); // what goes again, as it was

    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByText("Your total is waiting for an answer.")).toBeTruthy();
    for (const name of ["Record a payment", "Release the claim", TOTAL]) expect(screen.getByRole("button", { name })).toBeDisabled();
    expect(screen.queryByLabelText("Final total")).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: "Check the total waiting for an answer" }));
    await fireEvent.press(screen.getByRole("button", { name: "Send the same again" }));
    expect(await screen.findByText(`Saved: ${heading(130000)}.`)).toBeTruthy();
    const [first, second] = server.posts();
    expect(server.posts()).toHaveLength(2);
    expect(second!.body).toEqual(first!.body);
    expect(second!.headers.get("Idempotency-Key")).toBe(first!.headers.get("Idempotency-Key"));
    expect(server.state.activity.filter((e) => e.action === "finalise")).toHaveLength(1); // saved once
    expect(await screen.findByLabelText(`Bill: ${R(130000)}`)).toBeTruthy();
    expect(screen.queryByText("Your total is waiting for an answer.")).toBeNull();
  });

  test("a second tap while it's out sends nothing more", async () => {
    const server = planServer(estimate());
    await mount(server);
    await opened(server, "Electricity");
    await reviewingTotal("1300");
    let release!: () => void;
    server.state.holdWrites = new Promise<void>((r) => (release = r));
    const confirm = screen.getByRole("button", { name: `Confirm: ${heading(130000)}` });
    await fireEvent.press(confirm);
    await fireEvent.press(confirm);
    await act(async () => release());
    expect(await screen.findByText(`Saved: ${heading(130000)}.`)).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
  });

  test("the bill changed on screen since the review: nothing sent; the total typed comes back to confirm against the new one", async () => {
    const server = planServer(estimate());
    await mount(server);
    await opened(server, "Electricity");
    await reviewingTotal("1300");
    // Bob's payment, read on refresh.
    server.state.version = 8;
    server.state.plan = { ...server.state.plan, usedMinor: 60000, remainingMinor: 64000 };
    await act(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh());
    await fireEvent.press(screen.getByRole("button", { name: `Confirm: ${heading(130000)}` }));
    expect(await screen.findByText(FINALISE_MESSAGES.stale)).toBeTruthy();
    expect(server.posts()).toHaveLength(0);
    expect(screen.getByLabelText("Final total").props.value).toBe(R(130000));

    await fireEvent.press(screen.getByRole("button", { name: "Review the total" }));
    expect(await screen.findByText(`Paid so far: ${R(60000)}`)).toBeTruthy();
    expect(screen.getByText(`Left to pay: ${R(70000)}`)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: `Confirm: ${heading(130000)}` }));
    expect(await screen.findByText(`Saved: ${heading(130000)}.`)).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    expect(server.posts()[0]!.body.version).toBe(8);
  });

  test("the ledger moved on first: not saved, the bill read again, and nothing kept to send again", async () => {
    const server = planServer(estimate());
    await mount(server);
    await opened(server, "Electricity");
    await reviewingTotal("1300");
    server.state.version = 8; // with no live event about it yet
    await fireEvent.press(screen.getByRole("button", { name: `Confirm: ${heading(130000)}` }));
    expect(await screen.findByText(FINALISE_MESSAGES.stale)).toBeTruthy();
    await waitFor(() => expect(server.planGets()).toBe(3));
    expect(screen.queryByText("Your total is waiting for an answer.")).toBeNull();
    expect(server.state.plan.estimated).toBe(true);
  });

  test("refused by the ledger: its reason, back on the total as typed, nothing kept", async () => {
    const server = planServer(estimate());
    server.state.refuseNext = { status: 400, body: { title: "validation_failed", code: "validation_failed", detail: "Confirm a bill total that covers payments to date." } };
    await mount(server);
    await opened(server, "Electricity");
    await reviewingTotal("1300");
    await fireEvent.press(screen.getByRole("button", { name: `Confirm: ${heading(130000)}` }));
    expect(await screen.findByText("Confirm a bill total that covers payments to date.")).toBeTruthy();
    expect(screen.getByLabelText("Final total").props.value).toBe(R(130000));
    expect(screen.queryByText("Your total is waiting for an answer.")).toBeNull();
    expect(server.state.plan.estimated).toBe(true);
  });

  test("an answer that doesn't show the total confirmed is never called saved; the bill is read again", async () => {
    const server = planServer(estimate());
    await mount(server);
    await opened(server, "Electricity");
    await reviewingTotal("1300");
    const p = server.state.plan;
    server.state.refuseNext = { status: 200, body: { version: 8, currency: "ZAR", month: "2026-12", household: false, coordinatorId: null, meId: ME, reminders: false,
      removedIds: [], missingRates: 0, activity: [], items: [{ id: BILL, kind: "bill", title: p.title, category: p.category, amountMinor: 124000, usedMinor: 40000,
        remainingMinor: 84000, dueOn: p.dueOn, monthly: false, estimated: true, claimedBy: ME, holderId: null, closed: false }] } };
    await fireEvent.press(screen.getByRole("button", { name: `Confirm: ${heading(130000)}` }));
    expect(await screen.findByText(FINALISE_MESSAGES.unconfirmed)).toBeTruthy();
    expect(screen.queryByText(/^Saved: /)).toBeNull();
    await waitFor(() => expect(server.planGets()).toBe(3));
    expect(screen.getByLabelText(`Estimated bill: ${R(124000)}`)).toBeTruthy();
    expect(screen.queryByText("Your total is waiting for an answer.")).toBeNull();
  });

  test("offline: nothing is sent or started; back online it can be", async () => {
    const server = planServer(estimate());
    await mount(server);
    await opened(server, "Electricity");
    await reviewingTotal("1300");
    await connection(false);
    await fireEvent.press(screen.getByRole("button", { name: `Confirm: ${heading(130000)}` }));
    expect(await screen.findByText(FINALISE_MESSAGES.offline)).toBeTruthy();
    expect(server.posts()).toHaveLength(0);

    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: TOTAL })).toBeDisabled();
    expect(screen.getAllByText(FINALISE_MESSAGES.offline).length).toBeGreaterThan(0);
    await connection(true);
    await waitFor(() => expect(screen.getByRole("button", { name: TOTAL })).not.toBeDisabled());
    expect(server.posts()).toHaveLength(0);
  });

  test("removed from the group meanwhile: the bill is gone", async () => {
    const server = planServer(estimate());
    await mount(server);
    await opened(server, "Electricity");
    await reviewingTotal("1300");
    server.state.member = false;
    await fireEvent.press(screen.getByRole("button", { name: `Confirm: ${heading(130000)}` }));
    expect(await screen.findByText(MESSAGES.gone)).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  test("another account signs in while it's out: its answer shows nowhere", async () => {
    const server = planServer(estimate());
    const { switchTo } = await mount(server);
    await opened(server, "Electricity");
    await reviewingTotal("1300");
    let release!: () => void;
    server.state.holdWrites = new Promise<void>((r) => (release = r));
    await fireEvent.press(screen.getByRole("button", { name: `Confirm: ${heading(130000)}` }));
    await waitFor(() => expect(server.posts()).toHaveLength(1));

    await switchTo("bob");
    expect(await screen.findByRole("button", { name: "Record a payment" })).toBeTruthy();
    expect(screen.queryByRole("header", { name: "Check before saving" })).toBeNull();
    await act(async () => release());
    await waitFor(() => expect(server.state.answered).toBeGreaterThan(0));
    await act(() => new Promise<void>((r) => setTimeout(r, 0)));
    expect(screen.queryByText(/^Saved: /)).toBeNull();
    expect(screen.queryByText("Your total is waiting for an answer.")).toBeNull();
    expect(server.posts()).toHaveLength(1);
  });
});

describe("confirming one month of a monthly estimated bill", () => {
  const TOTAL = "Confirm the total";
  /** January 2099's Electricity, estimated at R 1 240,00 with R 400,00 paid, claimed by Alice, read on December 2026's plan. */
  const january = (over: Partial<PlanResource> = {}) =>
    bill({ monthly: true, estimated: true, claimedBy: ME, usedMinor: 40000, remainingMinor: 84000, dueOn: "2099-01-15", ...over });
  const heading = (minor: number, due = "15 Jan 2099") => `The total of Electricity due ${due} is ${R(minor)}`;
  const LATER = [
    "Only the bill due 15 Jan 2099 changes: the other months of Electricity keep their own figures.",
    "Later months stay as they are, estimates included: this total isn't carried into them.",
  ];

  async function reviewingTotal(typed: string) {
    await fireEvent.press(screen.getByRole("button", { name: TOTAL }));
    expect(await screen.findByRole("header", { name: TOTAL })).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Final total"), typed);
    await fireEvent.press(screen.getByRole("button", { name: "Review the total" }));
    expect(await screen.findByRole("header", { name: "Check before saving" })).toBeTruthy();
  }

  test("part paid, by its claimant: its own due date with the year, then that month alone confirmed and saved once the ledger shows it", async () => {
    const server = planServer(january());
    await mount(server);
    await opened(server, "Electricity");
    // The plan read is December 2026's; the bill says which month's it is by its own due date.
    for (const label of ["Due: 15 Jan 2099", "Repeats: Every month", `Estimated bill: ${R(124000)}`]) expect(screen.getByLabelText(label)).toBeTruthy();
    expect(screen.getByText("Each month of this bill is its own. This is the one due 15 Jan 2099.")).toBeTruthy();
    expect(screen.queryByText(FINALISE_MESSAGES.monthly)).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: TOTAL }));
    expect(screen.getByText("This is the bill due 15 Jan 2099. Only its total is confirmed: the other months stay as they are.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    await reviewingTotal("1300");
    for (const line of [heading(130000), "Due: 15 Jan 2099", `Estimated: ${R(124000)}`, `Final total: ${R(130000)}`, `Paid so far: ${R(40000)}`,
      `Left to pay: ${R(90000)}`, `${R(90000)} will be left to pay.`, ...LATER, "Nothing is paid or recorded, and nobody owes anything. Payments already recorded stay."]) {
      expect(screen.getByText(line)).toBeTruthy();
    }
    expect(server.posts()).toHaveLength(0);

    await fireEvent.press(screen.getByRole("button", { name: `Confirm: ${heading(130000)}` }));
    expect(await screen.findByText(`Saved: ${heading(130000)}.`)).toBeTruthy();
    const [call] = server.posts();
    expect(server.posts()).toHaveLength(1);
    // That month's bill by its own ID, against the month on screen: nothing about the series, no due date, no money.
    expect(call!.body).toEqual({ id: call!.body.id, version: 7, month: "2026-12", action: "finalise", itemId: BILL, amountMinor: 130000,
      monthly: false, estimated: false, pooled: false });
    expect(call!.headers.get("Idempotency-Key")).toBe(call!.body.id);
    expect(await screen.findByLabelText(`Bill: ${R(130000)}`)).toBeTruthy();
    for (const fact of [`Paid so far: ${R(40000)}`, `Left to pay: ${R(90000)}`, "Due: 15 Jan 2099", "Repeats: Every month", "Claimed by: You"]) {
      expect(screen.getByLabelText(fact)).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: TOTAL })).toBeNull();
    expect(queue.has("alice")).toBe(false); // no money moved
  });

  test("the household's coordinator, on Bob's claim: exactly what's paid marks that month paid", async () => {
    const server = planServer(january({ claimedBy: BOB }), { kind: "household" });
    await mount(server);
    await opened(server, "Electricity");
    await reviewingTotal("400");
    expect(screen.getByText("That's all paid already, so the bill is marked paid.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: `Confirm: ${heading(40000)}` }));
    expect(await screen.findByLabelText(`Electricity, Paid, ${R(40000)} paid`)).toBeTruthy();
    expect(server.posts().map((c) => c.body.action)).toEqual(["finalise"]);
    expect(server.state.plan.claimedBy).toBe(BOB);
  });

  test("under what's paid is refused before any review or request", async () => {
    const server = planServer(january());
    await mount(server);
    await opened(server, "Electricity");
    await fireEvent.press(screen.getByRole("button", { name: TOTAL }));
    await fireEvent.changeText(screen.getByLabelText("Final total"), "399,99");
    await fireEvent.press(screen.getByRole("button", { name: "Review the total" }));
    expect(await screen.findByText(`${R(40000)} is paid already. Confirm a total of at least that.`)).toBeTruthy();
    expect(screen.queryByRole("header", { name: "Check before saving" })).toBeNull();
    expect(server.posts()).toHaveLength(0);
  });

  test.each([["Bob's claim", BOB], ["nobody's claim", null]])("never offered on %s to a member who doesn't coordinate, and nothing said", async (_, claimedBy) => {
    await mount(planServer(january({ claimedBy })));
    expect(await screen.findByRole("header", { name: "Electricity" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: TOTAL })).toBeNull();
    expect(screen.queryByText(FINALISE_MESSAGES.monthly)).toBeNull();
    expect(screen.getByRole("button", { name: "Record a payment" })).toBeTruthy();
  });

  test("a lost reply: only the very same month's total goes again with its operation ID, and it's saved once", async () => {
    const server = planServer(january());
    await mount(server);
    await opened(server, "Electricity");
    await reviewingTotal("1300");
    server.state.loseNextReply = true;
    await fireEvent.press(screen.getByRole("button", { name: `Confirm: ${heading(130000)}` }));
    expect(await screen.findByText(FINALISE_MESSAGES.uncertain)).toBeTruthy();
    expect(screen.getByText(heading(130000))).toBeTruthy(); // naming its month, as it was
    expect(screen.getByText("Due: 15 Jan 2099")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Send the same again" }));
    expect(await screen.findByText(`Saved: ${heading(130000)}.`)).toBeTruthy();
    const [first, second] = server.posts();
    expect(server.posts()).toHaveLength(2);
    expect(second!.body).toEqual(first!.body);
    expect(second!.headers.get("Idempotency-Key")).toBe(first!.headers.get("Idempotency-Key"));
    expect(server.state.activity.filter((e) => e.action === "finalise")).toHaveLength(1);
  });

  test("another month's bill on screen since the review: nothing sent; confirmed again, naming the month it is now", async () => {
    const server = planServer(january());
    await mount(server);
    await opened(server, "Electricity");
    await reviewingTotal("1300");
    server.state.version = 8;
    server.state.plan = { ...server.state.plan, dueOn: "2099-02-15" };
    await act(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh());
    await fireEvent.press(screen.getByRole("button", { name: `Confirm: ${heading(130000)}` }));
    expect(await screen.findByText(FINALISE_MESSAGES.stale)).toBeTruthy();
    expect(server.posts()).toHaveLength(0);

    await fireEvent.press(screen.getByRole("button", { name: "Review the total" }));
    expect(await screen.findByText(heading(130000, "15 Feb 2099"))).toBeTruthy();
    expect(screen.getByText("Due: 15 Feb 2099")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: `Confirm: ${heading(130000, "15 Feb 2099")}` }));
    expect(await screen.findByText(`Saved: ${heading(130000, "15 Feb 2099")}.`)).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    expect(server.posts()[0]!.body.version).toBe(8);
  });

  test("an answer showing this bill as another month's is never called saved; the bill is read again", async () => {
    const server = planServer(january());
    await mount(server);
    await opened(server, "Electricity");
    await reviewingTotal("1300");
    const p = server.state.plan;
    server.state.refuseNext = { status: 200, body: { version: 8, currency: "ZAR", month: "2026-12", household: false, coordinatorId: null, meId: ME, reminders: false,
      removedIds: [], missingRates: 0, activity: [], items: [{ id: BILL, kind: "bill", title: p.title, category: p.category, amountMinor: 130000, usedMinor: 40000,
        remainingMinor: 90000, dueOn: "2099-02-15", monthly: true, estimated: false, claimedBy: ME, holderId: null, closed: false }] } };
    await fireEvent.press(screen.getByRole("button", { name: `Confirm: ${heading(130000)}` }));
    expect(await screen.findByText(FINALISE_MESSAGES.unconfirmed)).toBeTruthy();
    expect(screen.queryByText(/^Saved: /)).toBeNull();
    await waitFor(() => expect(server.planGets()).toBe(3));
    expect(screen.getByLabelText(`Estimated bill: ${R(124000)}`)).toBeTruthy();
    expect(screen.queryByText("Your total is waiting for an answer.")).toBeNull();
  });

  test("refused by the ledger (no longer the caller's to confirm): its reason, nothing kept, that month still an estimate", async () => {
    const server = planServer(january());
    server.state.refuseNext = { status: 400, body: { title: "validation_failed", code: "validation_failed", detail: "Confirm a bill total that covers payments to date." } };
    await mount(server);
    await opened(server, "Electricity");
    await reviewingTotal("1300");
    await fireEvent.press(screen.getByRole("button", { name: `Confirm: ${heading(130000)}` }));
    expect(await screen.findByText("Confirm a bill total that covers payments to date.")).toBeTruthy();
    expect(screen.queryByText("Your total is waiting for an answer.")).toBeNull();
    expect(server.state.plan.estimated).toBe(true);
  });

  test("another account signs in while it's out: its answer shows nowhere", async () => {
    const server = planServer(january());
    const { switchTo } = await mount(server);
    await opened(server, "Electricity");
    await reviewingTotal("1300");
    let release!: () => void;
    server.state.holdWrites = new Promise<void>((r) => (release = r));
    await fireEvent.press(screen.getByRole("button", { name: `Confirm: ${heading(130000)}` }));
    await waitFor(() => expect(server.posts()).toHaveLength(1));
    await switchTo("bob");
    expect(await screen.findByRole("button", { name: "Record a payment" })).toBeTruthy();
    await act(async () => release());
    await waitFor(() => expect(server.state.answered).toBeGreaterThan(0));
    await act(() => new Promise<void>((r) => setTimeout(r, 0)));
    expect(screen.queryByText(/^Saved: /)).toBeNull();
    expect(screen.queryByRole("header", { name: "Check before saving" })).toBeNull();
    expect(server.posts()).toHaveLength(1);
  });
});

describe("who put in what on a pot", () => {
  const people = () => screen.queryAllByTestId("pot-person").map((e) => e.props.accessibilityLabel as string);
  const heading = () => screen.queryByRole("header", { name: POT_PEOPLE_MESSAGES.heading });

  test("a pot Bob keeps: funded by what's put in net of refunds, held apart; the sums down to what Bob holds; each person's net in, refunds to whom, pledges apart, asks left", async () => {
    // I put in R2000; Bob R300; someone since removed R1000, R300 of it refunded by Bob; Bob spent R500. 3300 - 300 - 500 = 2500.
    // Towards the R12000 goal: 3300 - 300 = 3000, as the ledger's R9000 to go says: 25% funded, R2500 held.
    const server = planServer(pot({ custody: "holder", holderId: BOB, usedMinor: 250000, remainingMinor: 900000, pledgedMinor: 20000,
      askPerMemberMinor: 200000, askLeftMinor: 0, dueOn: "2099-03-01" }));
    server.state.activity = [
      event({ action: "pledge", actorId: ME, amountMinor: 20000 }),
      event({ action: "spend", actorId: BOB, amountMinor: 50000 }),
      event({ action: "refund", actorId: BOB, amountMinor: 30000, memberId: CAT }),
      event({ action: "deposit", actorId: CAT, amountMinor: 100000, memberId: BOB }),
      event({ action: "deposit", actorId: BOB, amountMinor: 30000, memberId: BOB }),
      event({ action: "deposit", actorId: ME, amountMinor: 200000, memberId: BOB }),
    ];
    await mount(server);
    await opened(server, "Cape Town trip");
    expect(headline(`Cape Town trip, Open, ${R(300000)} of ${R(1200000)}, 25% funded`)).toBeTruthy();
    expect(screen.queryByLabelText(/20% funded/)).toBeNull();
    expect(screen.getByText(`${R(50000)} spent from it still counts towards the goal. ${R(250000)} is held now.`)).toBeTruthy();
    for (const fact of [`In the pot: ${R(250000)}`, `To go: ${R(900000)}`, "Needed by: 1 Mar 2099", `Pledged, not yet in: ${R(20000)}`,
      `Your part left: All in`, "Kept by: Bob"]) {
      expect(screen.getByLabelText(fact)).toBeTruthy();
    }
    expect(heading()).toBeTruthy();
    for (const line of [`Put in by everyone: ${R(330000)}`, `Refunded: ${R(30000)}`, `Spent from it: ${R(50000)}`, `Held now, by Bob: ${R(250000)}`]) {
      expect(screen.getByLabelText(line)).toBeTruthy();
    }
    expect(people()).toEqual([
      `You: Put in ${R(200000)}. Pledged ${R(20000)}: a promise, not money in the pot. All of the ${R(200000)} asked is in.`,
      `Bob: Put in ${R(30000)}. Spent ${R(50000)} from it. Holds the ${R(250000)} in the pot. ${R(170000)} of the ${R(200000)} asked still to put in.`,
      `A former member: Put in ${R(100000)}, ${R(30000)} refunded: ${R(70000)} net.`,
    ]);
    // The history is as it was: none of this reads as an entry.
    expect(history()).toEqual([`You pledged ${R(20000)}, 5 Dec 2026`, `Bob added ${R(30000)}, 5 Dec 2026`, `You added ${R(200000)}, 5 Dec 2026`]);
    expect(server.calls.filter((c) => c.method === "GET" && c.path !== server.base && c.path !== `/groups/${G}`)).toEqual([]); // nothing more read
  });

  test("each person keeps their own: exact parts, then the ledger's answer to adding money, never a guess before it", async () => {
    const server = planServer(pot());
    server.state.activity = [
      event({ action: "withdraw", actorId: ME, amountMinor: 50000 }),
      event({ action: "contribute", actorId: ME, amountMinor: 470000 }),
      event({ action: "contribute", actorId: BOB, amountMinor: 300000 }),
    ];
    await mount(server);
    await opened(server, "Cape Town trip");
    expect(screen.getByLabelText(`Taken out: ${R(50000)}`)).toBeTruthy();
    expect(screen.getByLabelText(`Held now, by whoever put it in: ${R(720000)}`)).toBeTruthy();
    expect(people()).toEqual([
      `You: Put in ${R(470000)}, took out ${R(50000)}: ${R(420000)} net. Holds ${R(420000)} of the pot's money.`,
      `Bob: Put in ${R(300000)}. Holds ${R(300000)} of the pot's money.`,
    ]);

    await reviewing("Add money", "Amount to add", "10");
    expect(people()[0]).toBe(`You: Put in ${R(470000)}, took out ${R(50000)}: ${R(420000)} net. Holds ${R(420000)} of the pot's money.`);
    await fireEvent.press(confirmButton(`Add ${R(1000)} to Cape Town trip`));
    expect(await screen.findByText(`Saved: Add ${R(1000)} to Cape Town trip.`)).toBeTruthy();
    expect(screen.getByLabelText(`Put in by everyone: ${R(771000)}`)).toBeTruthy();
    expect(people()).toEqual([
      `You: Put in ${R(471000)}, took out ${R(50000)}: ${R(421000)} net. Holds ${R(421000)} of the pot's money.`,
      `Bob: Put in ${R(300000)}. Holds ${R(300000)} of the pot's money.`,
    ]);
  });

  test("a history that doesn't reach the ledger's figures withholds the breakdown, never the headline; each newer read decides afresh", async () => {
    const server = planServer(pot());
    await mount(server);
    await opened(server, "Cape Town trip");
    expect(headline(`Cape Town trip, Open, ${R(720000)} of ${R(1200000)}, 60% funded`)).toBeTruthy();
    expect(screen.getByText(POT_PEOPLE_MESSAGES.withheld)).toBeTruthy();
    expect(people()).toEqual([]);
    expect(screen.queryByLabelText(/^Put in by everyone: /)).toBeNull();

    const refresh = () => act(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh());
    server.state.version = 8;
    server.state.activity = [event({ action: "contribute", actorId: BOB, amountMinor: 720000 })];
    await refresh();
    expect(await screen.findByLabelText(`Bob: Put in ${R(720000)}. Holds ${R(720000)} of the pot's money.`)).toBeTruthy();
    expect(screen.queryByText(POT_PEOPLE_MESSAGES.withheld)).toBeNull();

    // Money in that the history doesn't show: the last breakdown goes rather than stand beside figures it no longer matches.
    server.state.version = 9;
    server.state.plan = { ...server.state.plan, usedMinor: 730000, remainingMinor: 470000 };
    await refresh();
    expect(await screen.findByLabelText(`Cape Town trip, Open, ${R(730000)} of ${R(1200000)}, 60% funded`)).toBeTruthy();
    expect(screen.getByText(POT_PEOPLE_MESSAGES.withheld)).toBeTruthy();
    expect(people()).toEqual([]);
  });

  test("closed with nothing in: said so, nobody listed, nothing offered", async () => {
    const server = planServer(pot({ custody: "holder", holderId: ME, usedMinor: 0, remainingMinor: 1200000, closed: true, askPerMemberMinor: 100000, askLeftMinor: 100000 }));
    server.state.activity = [event({ action: "cancel", actorId: ME, amountMinor: 0 })];
    await mount(server);
    await opened(server, "Cape Town trip");
    expect(heading()).toBeTruthy();
    expect(screen.getByText(POT_PEOPLE_MESSAGES.empty)).toBeTruthy();
    expect(screen.getByText("This plan is closed.")).toBeTruthy();
    expect(people()).toEqual([]);
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  test("a long name is kept whole, never cut to fit a narrow phone", async () => {
    const long = "Bartholomew Fitzgerald-Montgomery the Third of Upper Walmer";
    const server = planServer(pot({ usedMinor: 1000, remainingMinor: 1199000 }));
    server.state.members = [member(ME, "Alice"), member(BOB, long)];
    server.state.activity = [event({ action: "contribute", actorId: BOB, amountMinor: 1000 })];
    await mount(server);
    await opened(server, "Cape Town trip");
    expect(people()).toEqual(["You: Nothing put in yet.", `${long}: Put in ${R(1000)}. Holds ${R(1000)} of the pot's money.`]);
    expect(screen.getByText(long).props.numberOfLines).toBeUndefined();
  });

  test.each([["a bill", bill(), "Electricity"], ["a budget", budget(), "Groceries"]])("%s has no breakdown", async (_, plan, title) => {
    await mount(planServer(plan));
    expect(await screen.findByRole("header", { name: title })).toBeTruthy();
    expect(heading()).toBeNull();
    expect(screen.queryByText(POT_PEOPLE_MESSAGES.withheld)).toBeNull();
    expect(screen.queryByLabelText(/^Needed by: /)).toBeNull();
    expect(people()).toEqual([]);
  });
});

describe("who paid what on a bill", () => {
  const payers = () => screen.queryAllByTestId("bill-payer").map((e) => e.props.accessibilityLabel as string);
  const heading = () => screen.queryByRole("header", { name: BILL_PAYMENT_MESSAGES.heading });
  const refresh = () => act(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh());
  const [EXPENSE, LINKED, UNDONE] = ["66666666-6666-4666-8666-666666666661", "66666666-6666-4666-8666-666666666662", "66666666-6666-4666-8666-666666666663"];
  const NOVEMBER = "22222222-2222-4222-8222-222222222224";

  test("each person's payments by date, a reversed one not counted, Bob's claim apart from any payment; the history and its proof as they were", async () => {
    const server = planServer(bill({ usedMinor: 50000, remainingMinor: 74000, claimedBy: BOB }));
    const undone = event({ itemId: BILL, action: "pay", actorId: ME, amountMinor: 5000, date: "2026-12-06", reversed: true, sourceId: UNDONE });
    server.state.activity = [
      event({ itemId: BILL, action: "pay", actorId: ME, amountMinor: 30000, date: "2026-12-10", sourceId: EXPENSE }),
      event({ itemId: BILL, action: "link", actorId: BOB, amountMinor: 20000, date: "2026-12-02", sourceId: LINKED }),
      event({ itemId: BILL, action: "reverse", actorId: ME, amountMinor: 0, date: "2026-12-07", sourceId: undone.id }),
      undone,
      event({ itemId: BILL, action: "claim", actorId: BOB, amountMinor: 0 }),
    ];
    await mount(server);
    await opened(server, "Electricity");
    expect(headline(`Electricity, Unpaid, ${R(74000)} left to pay`)).toBeTruthy();
    expect(heading()).toBeTruthy();
    for (const fact of [`Bill total: ${R(124000)}`, `Total paid: ${R(50000)}`, `Still to pay: ${R(74000)}`, `Reversed, not counted: ${R(5000)}`]) {
      expect(screen.getByLabelText(fact)).toBeTruthy();
    }
    expect(payers()).toEqual([
      `You: Recorded ${R(30000)} in 1 payment. ${R(30000)} on 10 Dec 2026, recorded as an expense. ${R(5000)} on 6 Dec 2026, reversed: not counted.`,
      `Bob: Recorded ${R(20000)} in 1 payment. Claimed this bill: a claim isn't a payment. ${R(20000)} on 2 Dec 2026, linked expense, all payers combined.`,
    ]);
    expect(screen.getByText(BILL_PAYMENT_MESSAGES.debts)).toBeTruthy();
    // The history is as it was, and proof is only there, only for my payment that stands.
    expect(history()).toEqual([`You paid ${R(30000)}, 10 Dec 2026`, `You paid ${R(5000)}, 6 Dec 2026, reversed`]);
    const proof = screen.getAllByRole("button").map((b) => String(b.props.accessibilityLabel)).filter((l) => l.startsWith("Supporting proof"));
    expect(proof).toEqual([`Supporting proof, You paid ${R(30000)}, 10 Dec 2026`]);
    expect(server.calls.filter((c) => c.method === "GET" && c.path !== server.base && c.path !== `/groups/${G}`)).toEqual([]); // nothing more read
  });

  test("recording payments: the ledger's answer shows at once; Bob's arrives live; a history that stops adding up withholds it, never the headline", async () => {
    const server = planServer(bill(), { kind: "household" });
    await mount(server);
    await opened(server, "Electricity");
    expect(heading()).toBeTruthy();
    expect(screen.getByText(BILL_PAYMENT_MESSAGES.empty)).toBeTruthy();
    expect(payers()).toEqual([]);

    await reviewing("Record a payment", "Amount paid", "200", "Household money");
    await fireEvent.press(confirmButton(`Pay ${R(20000)} towards Electricity`));
    expect(await screen.findByText(`Saved: Pay ${R(20000)} towards Electricity.`)).toBeTruthy();
    const day = dayText(server.posts()[0]!.body.date as string);
    expect(day).not.toBeNull();
    expect(screen.queryByText(BILL_PAYMENT_MESSAGES.empty)).toBeNull();
    for (const fact of [`Total paid: ${R(20000)}`, `Still to pay: ${R(104000)}`]) expect(screen.getByLabelText(fact)).toBeTruthy();
    expect(payers()).toEqual([`You: Recorded ${R(20000)} in 1 payment. ${R(20000)} on ${day}, from household money.`]);

    await reviewing("Record a payment", "Amount paid", "100", "Just me"); // an expense of my own
    await fireEvent.press(confirmButton(`Pay ${R(10000)} towards Electricity`));
    expect(await screen.findByText(`Saved: Pay ${R(10000)} towards Electricity.`)).toBeTruthy();
    expect(payers()).toEqual([
      `You: Recorded ${R(30000)} in 2 payments. ${R(10000)} on ${day}, recorded as an expense. ${R(20000)} on ${day}, from household money.`,
    ]);
    expect(server.planGets()).toBe(2); // the ledger's answers, never a guess and never another read

    const c = hub.connections[0]!;
    server.state.version += 1;
    server.state.plan = { ...server.state.plan, usedMinor: 34000, remainingMinor: 90000 };
    server.state.activity.unshift(event({ itemId: BILL, action: "pay", actorId: BOB, amountMinor: 4000, date: "2026-12-01", sourceId: EXPENSE }));
    await act(async () => c.emit("PlanChanged", { groupId: G, version: server.state.version }));
    expect(await screen.findByLabelText(`Bob: Recorded ${R(4000)} in 1 payment. ${R(4000)} on 1 Dec 2026, recorded as an expense.`)).toBeTruthy();
    expect(screen.getByLabelText(`Total paid: ${R(34000)}`)).toBeTruthy();

    // Money paid that the history doesn't show: the last breakdown goes rather than stand beside figures it no longer matches.
    server.state.version += 1;
    server.state.plan = { ...server.state.plan, usedMinor: 34001, remainingMinor: 89999 };
    await refresh();
    expect(await screen.findByLabelText(`Electricity, Unpaid, ${R(89999)} left to pay`)).toBeTruthy();
    expect(screen.getByText(BILL_PAYMENT_MESSAGES.withheld)).toBeTruthy();
    expect(payers()).toEqual([]);
    expect(screen.queryByLabelText(/^Total paid: /)).toBeNull();
  });

  test("an estimate confirmed: left against the estimate becomes left of the final total, once the ledger shows it", async () => {
    const server = planServer(bill({ estimated: true, claimedBy: ME, usedMinor: 40000, remainingMinor: 84000 }));
    server.state.activity = [event({ itemId: BILL, action: "pay", actorId: ME, amountMinor: 40000, date: "2026-12-05", sourceId: EXPENSE })];
    await mount(server);
    await opened(server, "Electricity");
    expect(screen.getByLabelText(`Estimated total: ${R(124000)}`)).toBeTruthy();
    expect(screen.getByLabelText(`Left against the estimate: ${R(84000)}`)).toBeTruthy();

    await fireEvent.press(screen.getByRole("button", { name: "Confirm the total" }));
    await fireEvent.changeText(screen.getByLabelText("Final total"), "1312,40");
    await fireEvent.press(screen.getByRole("button", { name: "Review the total" }));
    await fireEvent.press(screen.getByRole("button", { name: `Confirm: Electricity's total is ${R(131240)}` }));
    expect(await screen.findByLabelText(`Final total: ${R(131240)}`)).toBeTruthy();
    expect(screen.getByLabelText(`Still to pay: ${R(91240)}`)).toBeTruthy();
    expect(screen.getByText("Total confirmed as final by you on 21 Dec 2026.")).toBeTruthy();
    expect(screen.queryByLabelText(/^(Estimated total|Left against the estimate): /)).toBeNull();
    expect(payers()).toEqual([`You: Recorded ${R(40000)} in 1 payment. Claimed this bill: a claim isn't a payment. ${R(40000)} on 5 Dec 2026, recorded as an expense.`]);
  });

  test("one month of a monthly bill, closed part paid: only its own payments, a former member's named as such, what was left unpaid", async () => {
    const server = planServer(bill({ monthly: true, dueOn: "2099-12-24", usedMinor: 30000, remainingMinor: 94000, closed: true }));
    server.state.activity = [
      event({ itemId: BILL, action: "cancel", actorId: ME, amountMinor: 0 }),
      event({ itemId: NOVEMBER, action: "pay", actorId: BOB, amountMinor: 124000, date: "2026-11-20", sourceId: EXPENSE }), // another month's
      event({ itemId: BILL, action: "pay", actorId: CAT, amountMinor: 30000, date: "2026-12-03", sourceId: null }),
      event({ itemId: BILL, action: "scheduled", actorId: ME, amountMinor: 0 }),
    ];
    await mount(server);
    await opened(server, "Electricity");
    for (const fact of [`Total paid: ${R(30000)}`, `Unpaid when it closed: ${R(94000)}`]) expect(screen.getByLabelText(fact)).toBeTruthy();
    expect(screen.getByText("Only payments toward the one due 24 Dec 2099.")).toBeTruthy();
    expect(payers()).toEqual([`A former member: Recorded ${R(30000)} in 1 payment. ${R(30000)} on 3 Dec 2026, from household money.`]);
    expect(screen.queryByRole("button", { name: "Record a payment" })).toBeNull();
  });

  test.each([["a pot", pot(), "Cape Town trip"], ["a budget", budget(), "Groceries"]])("%s has none", async (_, plan, title) => {
    await mount(planServer(plan));
    expect(await screen.findByRole("header", { name: title })).toBeTruthy();
    expect(heading()).toBeNull();
    expect(payers()).toEqual([]);
  });
});

describe("the details on any phone and at any text size", () => {
  const usual = { window: Dimensions.get("window"), screen: Dimensions.get("screen") };
  /** The phone `width` points across with its text at `fontScale` (1 is 100%), as when it's turned or its settings change. */
  const phone = (width: number, fontScale: number) =>
    act(async () => Dimensions.set({ window: { ...usual.window, width, fontScale }, screen: { ...usual.screen, width, fontScale } }));
  afterEach(() => act(async () => Dimensions.set(usual)));
  const INSET = 33; // the screen's padding and a card's border and padding, each side
  const BUTTON = 17; // a button's border and padding inside the card, each side
  const WIDTHS = [320, 360, 393, 430];
  const SCALES = [1, 1.6, 2];
  const LONG = "Bartholomew Fitzgerald-Montgomery the Third of Upper Walmer";
  /** The ledger's largest amount (SplitCalculator.MaxTotalMinor): R 100 000 000,00, the widest figure it can hand over. */
  const MAX = 10_000_000_000;

  type Host = { type?: unknown; props: Record<string, unknown>; children?: (Host | string)[] | null };
  type Line = { text: string; size: number; props: Record<string, unknown> };
  /** Every run of text on screen as it's set: its words, its size, and how it's kept to fit. */
  function lines(node: Host = screen.root as unknown as Host, out: Line[] = []): Line[] {
    const kids = node.children ?? [];
    if (node.type === "Text" && kids.every((k) => typeof k === "string")) {
      out.push({ text: kids.join(""), size: (StyleSheet.flatten(node.props.style as never) as { fontSize?: number } | undefined)?.fontSize ?? 14, props: node.props });
      return out;
    }
    for (const k of kids) if (typeof k !== "string") lines(k, out);
    return out;
  }
  const figured = () => lines().filter((l) => /R\s\d/.test(l.text));
  const kept = (props: Record<string, unknown>) => props.numberOfLines === 1 && props.adjustsFontSizeToFit === true;

  /**
   * Every line with a figure in it that would split at `width` and `scale`: its widest figure or word too wide for a card
   * (a button's title, for its own padding), neither kept whole on one line nor grown only as far as it fits.
   */
  function split(width: number, scale: number, card = width - 2 * INSET) {
    return figured().filter(({ text, size, props }) => {
      const room = text.startsWith("Confirm ") ? card - 2 * BUTTON : card;
      const widest = unbroken(text, size);
      if (widest * scale <= room || kept(props)) return false;
      const most = props.maxFontSizeMultiplier as number | undefined;
      return !(most !== undefined && most < scale && widest * most <= room + 0.01);
    }).map((l) => l.text);
  }
  const facts = () => screen.queryAllByTestId("fact");
  const beside = (fact: ReturnType<typeof facts>[number]) => (StyleSheet.flatten(fact.props.style) as { flexDirection?: string }).flexDirection === "row";
  const readOut = () => [...facts(), ...screen.queryAllByTestId("pot-person"), ...screen.queryAllByTestId("bill-payer")].map((e) => e.props.accessibilityLabel as string);
  const layout = (width: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width, height: 120 } } });

  test("320-430 points at 100%, 160% and 200%: a pot's figures, sums and people whole wherever they're set; side by side and at full size as designed at 100%; read out the same", async () => {
    const server = planServer(pot({ custody: "holder", holderId: BOB, usedMinor: 250000, remainingMinor: 900000, pledgedMinor: 20000,
      askPerMemberMinor: 200000, askLeftMinor: 0, dueOn: "2099-03-01" }));
    server.state.members = [member(ME, "Alice"), member(BOB, LONG)];
    server.state.activity = [
      event({ action: "pledge", actorId: ME, amountMinor: 20000 }),
      event({ action: "spend", actorId: BOB, amountMinor: 50000 }),
      event({ action: "refund", actorId: BOB, amountMinor: 30000, memberId: CAT }),
      event({ action: "deposit", actorId: CAT, amountMinor: 100000, memberId: BOB }),
      event({ action: "deposit", actorId: BOB, amountMinor: 30000, memberId: BOB }),
      event({ action: "deposit", actorId: ME, amountMinor: 200000, memberId: BOB }),
    ];
    await phone(393, 1);
    await mount(server);
    await opened(server, "Cape Town trip");
    const said = readOut();
    expect(said).toContain(`Kept by: ${LONG}`);
    expect(said).toContain(`Held now, by ${LONG}: ${R(250000)}`);
    for (const width of WIDTHS) {
      for (const scale of SCALES) {
        await phone(width, scale);
        expect({ width, scale, split: split(width, scale) }).toEqual({ width, scale, split: [] });
        expect(readOut()).toEqual(said);
        if (scale !== 1) continue;
        // As designed: each figure on the right of its label, nothing made smaller or held back from the phone's text size.
        const money = facts().filter((f) => /: R\s\d/.test(f.props.accessibilityLabel) && !f.props.accessibilityLabel.includes(LONG));
        expect(money.length).toBeGreaterThan(5);
        expect({ width, stacked: money.filter((f) => !beside(f)).map((f) => f.props.accessibilityLabel) }).toEqual({ width, stacked: [] });
        expect(figured().filter((l) => l.props.numberOfLines !== undefined || l.props.maxFontSizeMultiplier !== undefined).map((l) => l.text)).toEqual([]);
      }
    }
    // A long name keeps its whole self, over the label it goes with rather than squeezed beside it.
    const named = screen.getAllByText(LONG);
    expect(named.length).toBeGreaterThan(1); // who keeps it, and who put in what
    for (const name of named) expect([name.props.numberOfLines, name.props.adjustsFontSizeToFit]).toEqual([undefined, undefined]);
    expect(beside(screen.getByLabelText(`Kept by: ${LONG}`))).toBe(false);
  }, 15_000);

  test("the largest figure the ledger keeps, on a 280-point screen at 200%: the headline kept whole, smaller; facts over their labels; payments and history growing only as far as their figures fit; the card's own width decides once measured", async () => {
    const server = planServer(bill({ targetMinor: MAX, usedMinor: MAX, remainingMinor: 0, closed: true }));
    server.state.activity = [
      event({ itemId: BILL, action: "pay", actorId: ME, amountMinor: MAX, date: "2026-12-10", sourceId: "66666666-6666-4666-8666-666666666661" }),
    ];
    await phone(280, 2);
    await mount(server);
    await opened(server, "Electricity");
    const label = `Electricity, Paid, ${R(MAX)} paid`;
    const said = readOut();
    expect(said).toContain(`Bill: ${R(MAX)}`); // the exact figure, every digit, read out as one with its label
    expect(split(280, 2)).toEqual([]);
    expect(kept(within(headline(label)).getByText(R(MAX)).props)).toBe(true);
    const total = screen.getByLabelText(`Bill: ${R(MAX)}`);
    expect(beside(total)).toBe(false);
    expect(kept(within(total).getByText(R(MAX)).props)).toBe(true);
    const paid = screen.getByText(`${R(MAX)} on 10 Dec 2026, recorded as an expense`).props;
    expect(paid.numberOfLines).toBeUndefined(); // words still wrap between them
    expect(paid.maxFontSizeMultiplier).toBeGreaterThan(1);
    expect(paid.maxFontSizeMultiplier).toBeLessThan(2);
    const history = screen.getByText(`You paid ${R(MAX)}`).props;
    expect(history.maxFontSizeMultiplier).toBeGreaterThan(1);
    expect(history.maxFontSizeMultiplier).toBeLessThan(2);

    // Once measured, the card's own width decides, as on a tablet: room enough for every figure at full size.
    await fireEvent(headline(label), "layout", layout(760));
    expect(beside(screen.getByLabelText(`Bill: ${R(MAX)}`))).toBe(true);
    expect(within(headline(label)).getByText(R(MAX)).props.numberOfLines).toBeUndefined();
    await fireEvent(headline(label), "layout", layout(280 - 32));
    expect(split(280, 2)).toEqual([]);
    expect(kept(within(headline(label)).getByText(R(MAX)).props)).toBe(true);

    await phone(430, 1);
    await fireEvent(headline(label), "layout", layout(430 - 32));
    expect(split(430, 1)).toEqual([]);
    expect(figured().filter((l) => l.props.numberOfLines !== undefined || l.props.maxFontSizeMultiplier !== undefined).map((l) => l.text)).toEqual([]);
    for (const fact of [`Bill: ${R(MAX)}`, `Paid so far: ${R(MAX)}`]) expect(beside(screen.getByLabelText(fact))).toBe(true);
    expect(readOut()).toEqual(said);
  });

  test("a long payment's review at 320 points and 200%: its amount kept whole, the button saying Confirm with the same name, and once confirmed the same as ever", async () => {
    const amount = 9_876_543_210;
    const server = planServer(bill({ targetMinor: amount, remainingMinor: amount }));
    await mount(server);
    await opened(server, "Electricity");
    await phone(320, 2);
    await reviewing("Record a payment", "Amount paid", "98765432,10");
    const heading = `Pay ${R(amount)} towards Electricity`;
    expect(split(320, 2)).toEqual([]);
    const review = screen.getByLabelText(new RegExp(`^Check before saving: ${heading.replace(/\s+/g, " ")}\\.`));
    expect(kept(within(review).getByText(R(amount)).props)).toBe(true);
    for (const line of ["That pays the bill in full.", `You: ${R(amount / 2)}`, `Bob: ${R(amount / 2)}`]) expect(within(review).getByText(line)).toBeTruthy();
    expect(within(confirmButton(heading)).getByText("Confirm")).toBeTruthy();

    await phone(430, 1);
    expect(within(confirmButton(heading)).getByText(`Confirm ${R(amount)}`)).toBeTruthy();
    expect(within(review).getByText(R(amount)).props.numberOfLines).toBeUndefined();
    await phone(320, 2);
    await fireEvent.press(confirmButton(heading));
    expect(await screen.findByText(`Saved: ${heading}.`)).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    expect(server.posts()[0]!.body).toMatchObject({ amountMinor: amount, weights: { [ME]: 1, [BOB]: 1 } });
    expect(headline(`Electricity, Paid, ${R(amount)} paid`)).toBeTruthy();
    expect(split(320, 2)).toEqual([]);
  });

  test("the largest estimate the ledger keeps and a long total, on a 280-point screen at 200%: the form's figures and the review whole", async () => {
    const server = planServer(bill({ estimated: true, claimedBy: ME, targetMinor: MAX, usedMinor: 0, remainingMinor: MAX }));
    await mount(server);
    await opened(server, "Electricity");
    await phone(280, 2);
    await fireEvent.press(screen.getByRole("button", { name: "Confirm the total" }));
    const intro = screen.getByText(`The estimate was ${R(MAX)} and ${R(0)} is paid so far. Enter the bill's actual total: at least what's paid.`).props;
    expect(intro.numberOfLines).toBeUndefined();
    expect(intro.maxFontSizeMultiplier).toBeGreaterThan(1);
    expect(intro.maxFontSizeMultiplier).toBeLessThan(2);
    await fireEvent.changeText(screen.getByLabelText("Final total"), "98765432,10");
    await fireEvent.press(screen.getByRole("button", { name: "Review the total" }));
    const heading = `Electricity's total is ${R(9_876_543_210)}`;
    expect(split(280, 2)).toEqual([]);
    expect(kept(screen.getByText(R(9_876_543_210)).props)).toBe(true);
    expect(within(confirmButton(heading)).getByText("Confirm")).toBeTruthy();
    await phone(393, 1);
    expect(within(confirmButton(heading)).getByText(`Confirm ${R(9_876_543_210)}`)).toBeTruthy();
    expect(split(393, 1)).toEqual([]);
    expect(server.posts()).toEqual([]);
  });

  test("giving money back and correcting an entry in a card measured narrow, at 200%: what can go out, and what's held back, wrap whole", async () => {
    // I put in R 100 000 000,00, the most there is, and spent R 80 000 000,00 of it.
    const server = planServer(pot({ custody: "holder", holderId: ME, targetMinor: MAX, usedMinor: 2_000_000_000, remainingMinor: 0 }));
    server.state.activity = [
      event({ action: "spend", actorId: ME, amountMinor: 8_000_000_000 }),
      event({ action: "deposit", actorId: ME, amountMinor: MAX, memberId: ME }),
    ];
    await mount(server);
    await opened(server, "Cape Town trip");
    // Beside another app, say: the card's own width is narrower than the phone's.
    const narrow = async () => {
      await phone(320, 2);
      await fireEvent(screen.getByLabelText(/^Cape Town trip, /), "layout", layout(220));
    };
    await narrow();
    expect(split(320, 2, 220 - 34)).toEqual([]);
    await fireEvent.press(screen.getByRole("button", { name: "Give money back" }));
    const limitText = `You hold ${R(2_000_000_000)} for the pot. Give back up to what someone has in, and no more than is in the pot.`;
    const limit = screen.getByText(limitText).props;
    expect(limit.numberOfLines).toBeUndefined();
    expect(limit.maxFontSizeMultiplier).toBeGreaterThan(1);
    expect(limit.maxFontSizeMultiplier).toBeLessThan(2);
    await phone(393, 1);
    await fireEvent(screen.getByLabelText(/^Cape Town trip, /), "layout", layout(393 - 32));
    expect(screen.getByText(limitText).props.maxFontSizeMultiplier).toBeUndefined();
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));

    // What I put in can't be reversed while the spending since depends on it: held back, saying why.
    await narrow();
    await fireEvent.press(screen.getByRole("button", { name: CORRECTION_NAME }));
    expect(screen.getByText(CORRECTION_MESSAGES.blockedHeading)).toBeTruthy();
    const held = screen.getByText(`You added ${R(MAX)} · 5 Dec 2026`).props;
    expect(held.maxFontSizeMultiplier).toBeGreaterThan(1);
    expect(held.maxFontSizeMultiplier).toBeLessThan(2);
    expect(screen.getByLabelText(new RegExp(`^You added ${R(MAX).replace(/\s+/g, " ")} · 5 Dec 2026\\. `))).toBeTruthy();
    expect(server.posts()).toEqual([]);
  });
});

describe("renaming and closing", () => {
  /** The plan's creation entry, as PlanWriter records it (the planning calendar, for a later month of a monthly bill). */
  const created = (actorId: string, action = "collection", itemId = POT) => event({ itemId, action, actorId, amountMinor: 0, date: "2026-12-01" });
  const emptyPot = (over: Partial<PlanResource> = {}) => pot({ usedMinor: 0, remainingMinor: 1200000, ...over });
  const updates = (s: Server) => s.calls.filter((c) => c.method === "PATCH" && c.path === s.base);
  const button = (name: string) => screen.queryByRole("button", { name });
  const waitingChange = "Your change is waiting for an answer.";

  /** A plan Alice started. */
  function mine(plan: PlanResource, action = plan.kind === "pot" ? "collection" : plan.kind, opts?: Parameters<typeof planServer>[1]) {
    const server = planServer(plan, opts);
    server.state.activity = [created(ME, action, plan.id)];
    return server;
  }

  /** Opens Rename on `noun`, types `text` and asks for the review. */
  async function renaming(noun: string, text: string) {
    await fireEvent.press(screen.getByRole("button", { name: `Rename ${noun}` }));
    await fireEvent.changeText(await screen.findByLabelText("New name"), text);
    await fireEvent.press(screen.getByRole("button", { name: "Review the new name" }));
    expect(await screen.findByRole("header", { name: "Check before saving" })).toBeTruthy();
  }

  test("its creator renames it: the new name confirmed first; one update keyed by its operation ID; read again; history and actions kept", async () => {
    const server = mine(pot());
    server.state.activity.unshift(event({ amountMinor: 180000, date: "2026-12-05" }));
    await mount(server);
    await opened(server, "Cape Town trip");
    await renaming("this pot", "  Japan trip ");
    expect(screen.getByLabelText("Check before saving: Rename Cape Town trip to Japan trip. Everyone in the group will see the new name. " +
      "Its figures and history stay as they are, and no money moves.")).toBeTruthy();
    expect(updates(server)).toHaveLength(0);

    await fireEvent.press(confirmButton("Rename Cape Town trip to Japan trip"));
    expect(await screen.findByRole("header", { name: "Japan trip" })).toBeTruthy();
    expect(screen.getByText("Renamed: Japan trip.")).toBeTruthy();
    expect(updates(server)).toHaveLength(1);
    const [call] = updates(server);
    expect(call!.body).toEqual({ id: expect.any(String), version: 7, title: "Japan trip" });
    expect(call!.headers.get("Idempotency-Key")).toBe(call!.body.id);
    await waitFor(() => expect(server.planGets()).toBe(3)); // read again after the ledger's answer
    expect(history()).toEqual([`You added ${R(180000)}, 5 Dec 2026`]);
    expect(screen.getByLabelText(/^You renamed it, /)).toBeTruthy();
    expect(headline(`Japan trip, Open, ${R(720000)} of ${R(1200000)}, 60% funded`)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add money" })).not.toBeDisabled();
    expect(queue.has("alice")).toBe(false); // a rename moves no money: no reaction
  });

  test("a pot holding money can't be closed: what it holds is said, and nothing is offered or sent", async () => {
    const server = mine(pot());
    await mount(server);
    await opened(server, "Cape Town trip");
    expect(button("Close this pot")).toBeNull();
    expect(screen.getByText(`This pot holds ${R(720000)}. Give it back or spend it before closing: only an empty pot can be closed.`)).toBeTruthy();
    expect(button("Rename this pot")).toBeTruthy();
    expect(updates(server)).toHaveLength(0);
  });

  test("an empty pot: that it can't be undone, and that pledges were never money, said first; closed once; then nothing more offered", async () => {
    const server = mine(emptyPot({ pledgedMinor: 50000 }));
    await mount(server);
    await opened(server, "Cape Town trip");
    await fireEvent.press(screen.getByRole("button", { name: "Close this pot" }));
    expect(await screen.findByRole("header", { name: "Check before saving" })).toBeTruthy();
    for (const line of ["This can't be undone: a closed pot can't be reopened or renamed.",
      "Nothing more can be added, pledged or spent. It holds nothing, so no money moves and nobody owes anything.",
      `Pledges (${R(50000)}) were never money: nothing is collected or owed for them.`, "Its history stays as it is."]) {
      expect(screen.getByText(line)).toBeTruthy();
    }
    expect(updates(server)).toHaveLength(0);

    await fireEvent.press(confirmButton("Close Cape Town trip"));
    expect(await screen.findByText("Closed: Cape Town trip.")).toBeTruthy();
    expect(updates(server).map((c) => c.body)).toEqual([{ id: expect.any(String), version: 7, closed: true }]);
    expect(screen.getByText("This plan is closed.")).toBeTruthy();
    expect(screen.getByLabelText(/^You closed it, /)).toBeTruthy();
    for (const name of ["Add money", "Pledge", "Rename this pot", "Close this pot"]) expect(button(name)).toBeNull();
  });

  test("the ledger says the pot holds money the screen didn't know of: its reason, never closed, the pot read again", async () => {
    const server = mine(emptyPot());
    await mount(server);
    await opened(server, "Cape Town trip");
    await fireEvent.press(screen.getByRole("button", { name: "Close this pot" }));
    server.state.refuseNext = { status: 400, body: { title: "validation_failed", code: "validation_failed", detail: "Return or allocate funds before closing." } };
    await fireEvent.press(await screen.findByRole("button", { name: "Confirm: Close Cape Town trip" }));
    expect(await screen.findByText("Return or allocate funds before closing.")).toBeTruthy();
    expect(server.state.plan.closed).toBe(false);
    await waitFor(() => expect(server.planGets()).toBe(3));
    expect(screen.queryByRole("header", { name: "Check before saving" })).toBeNull();
    expect(screen.queryByText(waitingChange)).toBeNull();
  });

  test("one month of a monthly bill: only that month is renamed or closed, and the series carries on", async () => {
    const server = mine(bill({ monthly: true }), "scheduled");
    await mount(server);
    await opened(server, "Electricity");
    await renaming("this bill", "Power");
    expect(screen.getByText("Only this month's bill gets the new name: other months keep theirs, and new months are named after the first month.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));

    await fireEvent.press(screen.getByRole("button", { name: "Close this bill" }));
    expect(await screen.findByText("Only this month's bill closes: the monthly bill carries on, and new months are still added.")).toBeTruthy();
    expect(screen.getByText("Nothing more can be paid or claimed on it. No money moves: payments already recorded stay, and so does who owes whom from them.")).toBeTruthy();
    await fireEvent.press(confirmButton("Close Electricity"));
    expect(await screen.findByText("Closed: Electricity.")).toBeTruthy();
    expect(updates(server).map((c) => c.body)).toEqual([{ id: expect.any(String), version: 7, closed: true }]);
    for (const name of ["Record a payment", "I'll handle it", "Close this bill"]) expect(button(name)).toBeNull();
  });

  test.each<[string, string | null, string, boolean]>([
    ["Bob started it", BOB, "standard", false],
    ["nobody is named as starting it", null, "standard", false],
    ["Bob started it, in a household Alice coordinates", BOB, "household", true],
  ])("%s: offered only to its creator or the group's coordinator", async (_, creator, kind, offered) => {
    const server = planServer(bill(), { kind });
    if (creator) server.state.activity = [created(creator, "bill", BILL)];
    await mount(server);
    await opened(server, "Electricity");
    expect(button("Rename this bill") !== null).toBe(offered);
    expect(button("Close this bill") !== null).toBe(offered);
    expect(screen.getByRole("button", { name: "Record a payment" })).toBeTruthy(); // the money actions as they were
  });

  test("a lost reply: only the very same change goes again, nothing else can start meanwhile, and it's saved once", async () => {
    const server = mine(bill());
    await mount(server);
    await opened(server, "Electricity");
    server.state.loseNextReply = true; // it lands; the answer never comes
    await fireEvent.press(screen.getByRole("button", { name: "Close this bill" }));
    await fireEvent.press(await screen.findByRole("button", { name: "Confirm: Close Electricity" }));
    expect(await screen.findByText(MANAGE_MESSAGES.uncertain)).toBeTruthy();
    expect(server.state.plan.closed).toBe(true);

    await fireEvent.press(screen.getByRole("button", { name: "Close the review" }));
    expect(screen.getByText(waitingChange)).toBeTruthy();
    for (const name of ["Record a payment", "I'll handle it", "Rename this bill", "Close this bill"]) expect(button(name)).toBeDisabled();

    await fireEvent.press(screen.getByRole("button", { name: "Check the change waiting for an answer" }));
    expect(button("Confirm: Close Electricity")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Send the same change again" }));
    expect(await screen.findByText("Closed: Electricity.")).toBeTruthy();
    expect(updates(server)).toHaveLength(2);
    const [first, second] = updates(server);
    expect(second!.body).toEqual(first!.body);
    expect(second!.headers.get("Idempotency-Key")).toBe(first!.headers.get("Idempotency-Key"));
    expect(server.state.version).toBe(8); // closed once
    expect(screen.queryByText(waitingChange)).toBeNull();
  });

  test("a money action waiting for an answer holds renaming and closing back", async () => {
    const server = mine(emptyPot());
    await mount(server);
    await opened(server, "Cape Town trip");
    await reviewing("Add money", "Amount to add", "100");
    server.state.loseNextReply = true;
    await fireEvent.press(confirmButton(`Add ${R(10000)} to Cape Town trip`));
    expect(await screen.findByText(MESSAGES.uncertain)).toBeTruthy();
    expect(button("Rename this pot")).toBeDisabled();
    expect(screen.getByText(MANAGE_MESSAGES.held)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Rename this pot" }));
    expect(screen.queryByLabelText("New name")).toBeNull();
    expect(updates(server)).toHaveLength(0);
  });

  test("opening another action closes an open rename, and the other way round", async () => {
    const server = mine(pot());
    await mount(server);
    await opened(server, "Cape Town trip");
    await fireEvent.press(screen.getByRole("button", { name: "Rename this pot" }));
    expect(await screen.findByLabelText("New name")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Pledge" }));
    expect(screen.queryByLabelText("New name")).toBeNull();
    expect(await screen.findByLabelText("Amount to pledge")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Rename this pot" }));
    expect(screen.queryByLabelText("Amount to pledge")).toBeNull();
    expect(await screen.findByLabelText("New name")).toBeTruthy();
  });

  test("the plan changed first: not saved, read again, and confirmed again as a new operation", async () => {
    const server = mine(pot());
    await mount(server);
    await opened(server, "Cape Town trip");
    await renaming("this pot", "Japan trip");
    server.state.version = 8; // someone else's change, not yet on screen
    await fireEvent.press(confirmButton("Rename Cape Town trip to Japan trip"));
    expect(await screen.findByText(MANAGE_MESSAGES.stale)).toBeTruthy();
    await waitFor(() => expect(server.planGets()).toBe(3));
    expect(screen.getByLabelText("New name").props.value).toBe("Japan trip"); // back to the name as typed
    await fireEvent.press(screen.getByRole("button", { name: "Review the new name" }));
    await fireEvent.press(await screen.findByRole("button", { name: "Confirm: Rename Cape Town trip to Japan trip" }));
    expect(await screen.findByRole("header", { name: "Japan trip" })).toBeTruthy();
    const [stale, fresh] = updates(server);
    expect([stale!.body.version, fresh!.body.version]).toEqual([7, 8]);
    expect(fresh!.body.id).not.toBe(stale!.body.id);
  });

  test("a second tap while it's out sends nothing more", async () => {
    const server = mine(pot());
    await mount(server);
    await opened(server, "Cape Town trip");
    await renaming("this pot", "Japan trip");
    let release!: () => void;
    server.state.holdWrites = new Promise<void>((r) => (release = r));
    await fireEvent.press(confirmButton("Rename Cape Town trip to Japan trip"));
    await fireEvent.press(confirmButton("Rename Cape Town trip to Japan trip"));
    await act(async () => release());
    expect(await screen.findByText("Renamed: Japan trip.")).toBeTruthy();
    expect(updates(server)).toHaveLength(1);
  });

  test("offline: nothing is sent or started; back online it can be", async () => {
    const server = mine(pot());
    await mount(server);
    await opened(server, "Cape Town trip");
    await renaming("this pot", "Japan trip");
    await connection(false);
    await fireEvent.press(confirmButton("Rename Cape Town trip to Japan trip"));
    expect(await screen.findByText(MANAGE_MESSAGES.offline)).toBeTruthy();
    expect(updates(server)).toHaveLength(0);
    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(button("Rename this pot")).toBeDisabled();
    expect(screen.getByText(MANAGE_MESSAGES.offline)).toBeTruthy();
    await connection(true);
    await waitFor(() => expect(button("Rename this pot")).not.toBeDisabled());
  });

  test("removed from the group meanwhile: the plan is gone", async () => {
    const server = mine(pot());
    await mount(server);
    await opened(server, "Cape Town trip");
    await renaming("this pot", "Japan trip");
    server.state.member = false;
    await fireEvent.press(confirmButton("Rename Cape Town trip to Japan trip"));
    expect(await screen.findByText(MESSAGES.gone)).toBeTruthy();
    expect(server.state.plan.title).toBe("Cape Town trip");
  });

  test("another account signs in while it's out: its answer shows nowhere", async () => {
    const server = mine(pot());
    const { switchTo } = await mount(server);
    await opened(server, "Cape Town trip");
    await renaming("this pot", "Japan trip");
    let release!: () => void;
    server.state.holdWrites = new Promise<void>((r) => (release = r));
    await fireEvent.press(confirmButton("Rename Cape Town trip to Japan trip"));
    await waitFor(() => expect(updates(server)).toHaveLength(1));

    await switchTo("bob");
    expect(await screen.findByRole("header", { name: "Cape Town trip" })).toBeTruthy();
    await act(async () => release());
    await waitFor(() => expect(server.state.answered).toBeGreaterThan(0));
    await act(() => new Promise<void>((r) => setTimeout(r, 0)));
    expect(screen.queryByText("Renamed: Japan trip.")).toBeNull();
    expect(screen.queryByText(waitingChange)).toBeNull();
    expect(screen.queryByRole("header", { name: "Check before saving" })).toBeNull();
  });
});

describe("switching accounts", () => {
  test("the next account's screen starts afresh, and the last one's save, answered late, shows and signals nowhere", async () => {
    const server = planServer(pot());
    const { switchTo } = await mount(server);
    await opened(server, "Cape Town trip");
    await reviewing("Add money", "Amount to add", "1800");
    let release!: () => void;
    server.state.holdWrites = new Promise<void>((r) => (release = r));
    await fireEvent.press(confirmButton(`Add ${R(180000)} to Cape Town trip`));
    await waitFor(() => expect(server.posts()).toHaveLength(1));

    await switchTo("bob");
    expect(await screen.findByRole("button", { name: "Add money" })).toBeTruthy();
    expect(screen.queryByRole("header", { name: "Check before saving" })).toBeNull();

    await act(async () => release());
    await waitFor(() => expect(server.state.answered).toBeGreaterThan(0)); // alice's save landed and the app read the reply
    await act(() => new Promise<void>((r) => setTimeout(r, 0)));
    expect(server.state.plan.usedMinor).toBe(900000);
    expect(screen.queryByText(/^Saved: /)).toBeNull();
    expect(queue.has("alice")).toBe(false);
    expect(queue.has("bob")).toBe(false);
    expect(screen.getByRole("button", { name: "Add money" })).not.toBeDisabled();
    expect(screen.queryByText("Your last one is waiting for an answer.")).toBeNull();
  });
});

describe("linking a purchase already recorded", () => {
  const LINK = "Link a recorded purchase";
  const SPEND = "Spend on a recorded purchase";
  const HEADING = `Link ${R(50000)} to Electricity`;
  const ESKOM = `Eskom prepaid, ${R(50000)}, 3 Dec 2026. Paid by you.`;
  const REFUSED = "Link an unallocated purchase you paid, for the same full amount and currency.";
  /** Every read of the group's expenses, as path and query. */
  const reads = (server: Server) => server.calls.filter((c) => c.method === "GET" && c.path.startsWith(`/groups/${G}/expenses`)).map((c) => c.path + c.search);
  const LIST = `/groups/${G}/expenses?limit=30`;
  const ONE = `/groups/${G}/expenses/${E1}`;

  /** Opens the list, picks `name` and opens its review. */
  async function linking(action: string, name: string) {
    await fireEvent.press(screen.getByRole("button", { name: action }));
    await fireEvent.press(await screen.findByRole("radio", { name }));
    await fireEvent.press(screen.getByRole("button", { name: "Review the linked purchase" }));
    expect(await screen.findByRole("header", { name: "Check before saving" })).toBeTruthy();
  }

  test("to a bill: read only once asked; only what can be linked offered; read again, then its exact amount, currency, payer, date and what it does confirmed; one payment naming it", async () => {
    const server = planServer(bill());
    server.state.expenses = [
      expense(),
      expense({ id: E2, description: "Bob's lunch", payers: [{ memberId: BOB, amountMinor: 50000 }] }),
      expense({ id: E3, currency: "EUR" }),
    ];
    await mount(server);
    await opened(server, "Electricity");
    expect(reads(server)).toEqual([]); // nothing read unasked

    await fireEvent.press(screen.getByRole("button", { name: LINK }));
    expect(await screen.findByRole("radio", { name: ESKOM })).toBeTruthy();
    expect(screen.getAllByRole("radio")).toHaveLength(1);
    expect(screen.getByText(LINK_MESSAGES.intro.pay)).toBeTruthy();
    expect(screen.getByText("Checked the 3 newest of the group's expenses, which is all of them.")).toBeTruthy();
    expect(screen.getByText("Not shown: 1 you didn't pay and 1 in another currency.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Review the linked purchase" })).toBeDisabled(); // nothing picked for them
    expect(reads(server)).toEqual([LIST]); // this group's, and only now

    await fireEvent.press(screen.getByRole("radio", { name: ESKOM }));
    await fireEvent.press(screen.getByRole("button", { name: "Review the linked purchase" }));
    expect(await screen.findByRole("header", { name: "Check before saving" })).toBeTruthy();
    expect(screen.getByText(HEADING)).toBeTruthy();
    expect(screen.getByText("ZAR")).toBeTruthy();
    for (const line of ["\"Eskom prepaid\", 3 Dec 2026: paid by you.", `${R(74000)} will be left to pay.`,
      "No new expense is recorded: the purchase already in the group's expenses counts towards the bill.",
      `Who owes whom stays as the purchase has it: you ${R(25000)}, Bob ${R(25000)}.`]) {
      expect(screen.getByText(line)).toBeTruthy();
    }
    expect(server.posts()).toHaveLength(0);
    expect(reads(server)).toEqual([LIST, ONE]);

    await fireEvent.press(confirmButton(HEADING));
    expect(await screen.findByText(`Saved: ${HEADING}.`)).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    const [call] = server.posts();
    expect(call!.path).toBe(`${server.base}/payments`);
    expect(call!.body).toEqual({ id: expect.any(String), version: 7, amountMinor: 50000, date: "2026-12-03", note: null, expenseId: E1, pooled: false, weights: null });
    expect(call!.headers.get("Idempotency-Key")).toBe(call!.body.id);
    expect(reads(server)).toEqual([LIST, ONE, ONE]); // read once more right before it went
    expect(screen.getByLabelText(`Paid so far: ${R(50000)}`)).toBeTruthy();
    expect(screen.getByLabelText(`You linked a payment of ${R(50000)}, 3 Dec 2026`)).toBeTruthy();
    expect(screen.queryByRole("radio", { name: ESKOM })).toBeNull();
    // Not paid in full: the bell rings once for it, never a PAID stamp.
    expect(queue.take("alice")).toMatchObject({ kind: "ring", id: call!.body.id });
    expect(queue.take("alice")).toBeNull();
  });

  test("from a pot I hold: only what I paid for myself alone; held and left confirmed; one spend naming it; the goal as it was; no reaction", async () => {
    const server = planServer(pot({ custody: "holder", holderId: ME, targetMinor: 500000, usedMinor: 300000, remainingMinor: 200000 }));
    const wood = expense({ id: E2, description: "Braai wood", amountMinor: 12000, payers: [{ memberId: ME, amountMinor: 12000 }], shares: [{ memberId: ME, amountMinor: 12000 }] });
    server.state.expenses = [wood, expense()];
    await mount(server);
    await opened(server, "Cape Town trip");
    await linking(SPEND, `Braai wood, ${R(12000)}, 3 Dec 2026. Paid by you.`);
    expect(screen.queryByRole("radio", { name: ESKOM })).toBeNull();
    const heading = `Spend ${R(12000)} from Cape Town trip`;
    for (const line of [heading, `You hold ${R(300000)}: ${R(288000)} will be left in the pot.`, `The goal stays ${R(500000)}.`,
      "No new expense is recorded: the purchase already in the group's expenses is paid from the money you hold. It was yours alone, so nobody owes anything for it."]) {
      expect(screen.getByText(line)).toBeTruthy();
    }
    await fireEvent.press(confirmButton(heading));
    expect(await screen.findByText(`Saved: ${heading}.`)).toBeTruthy();
    const [call] = server.posts();
    expect(call!.path).toBe(`${server.base}/spends`);
    expect(call!.body).toEqual({ id: expect.any(String), version: 7, amountMinor: 12000, date: "2026-12-03", note: null, expenseId: E2, pooled: false });
    for (const fact of [`In the pot: ${R(288000)}`, `Goal: ${R(500000)}`, `To go: ${R(200000)}`]) expect(screen.getByLabelText(fact)).toBeTruthy();
    expect(queue.has("alice")).toBe(false);
  });

  test("the list says why one shared with others isn't offered from a pot, and offers nothing to link when nothing can be", async () => {
    const server = planServer(pot({ custody: "holder", holderId: ME, targetMinor: 500000, usedMinor: 300000, remainingMinor: 200000 }));
    server.state.expenses = [expense()];
    await mount(server);
    await opened(server, "Cape Town trip");
    await fireEvent.press(screen.getByRole("button", { name: SPEND }));
    expect(await screen.findByText("Not shown: 1 paid with or for others.")).toBeTruthy();
    expect(screen.getByText(LINK_MESSAGES.none)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Review the linked purchase" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: SPEND })).toBeTruthy();
    expect(server.posts()).toHaveLength(0);
  });

  test("already counted by another plan, as only the ledger knows: its reason, nothing kept, and it isn't offered again", async () => {
    const server = planServer(bill());
    server.state.expenses = [expense()];
    server.state.linked.add(E1);
    await mount(server);
    await opened(server, "Electricity");
    await linking(LINK, ESKOM);
    await fireEvent.press(confirmButton(HEADING));
    expect(await screen.findByText(REFUSED)).toBeTruthy();
    expect(await screen.findByText("Not shown: 1 Kitty wouldn't link.")).toBeTruthy();
    expect(screen.queryByRole("radio", { name: ESKOM })).toBeNull();
    expect(screen.queryByText("Your last one is waiting for an answer.")).toBeNull();
    expect(server.posts()).toHaveLength(1);
    expect(server.state.plan.usedMinor).toBe(0);
    expect(queue.has("alice")).toBe(false);
  });

  test("a lost reply: only the very same link goes again, nothing else can start meanwhile, and it's counted once", async () => {
    const server = planServer(bill());
    server.state.expenses = [expense()];
    await mount(server);
    await opened(server, "Electricity");
    await linking(LINK, ESKOM);
    server.state.loseNextReply = true; // it lands; the answer never comes
    await fireEvent.press(confirmButton(HEADING));
    expect(await screen.findByText(MESSAGES.uncertain)).toBeTruthy();
    expect(server.state.plan.usedMinor).toBe(50000);
    expect(screen.getByText(HEADING)).toBeTruthy(); // what goes again, as it was

    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByText("Your last one is waiting for an answer.")).toBeTruthy();
    for (const name of [LINK, "Record a payment"]) expect(screen.getByRole("button", { name })).toBeDisabled();

    await fireEvent.press(screen.getByRole("button", { name: "Check the one waiting for an answer" }));
    await fireEvent.press(screen.getByRole("button", { name: "Send the same again" }));
    expect(await screen.findByText(`Saved: ${HEADING}.`)).toBeTruthy();
    const [first, second] = server.posts();
    expect(server.posts()).toHaveLength(2);
    expect(second!.body).toEqual(first!.body);
    expect(second!.headers.get("Idempotency-Key")).toBe(first!.headers.get("Idempotency-Key"));
    expect(reads(server)).toEqual([LIST, ONE, ONE]); // sent again as it was, never read or checked again
    expect(server.state.plan.usedMinor).toBe(50000); // counted once
    expect(screen.getByLabelText(`Paid so far: ${R(50000)}`)).toBeTruthy();
    expect(screen.queryByText("Your last one is waiting for an answer.")).toBeNull();
  });

  test("the purchase changed after its review: nothing sent, back to the list as it is now, and the new one confirmed", async () => {
    const server = planServer(bill());
    server.state.expenses = [expense()];
    await mount(server);
    await opened(server, "Electricity");
    await linking(LINK, ESKOM);
    server.state.expenses = [expense({ version: 4, description: "Eskom prepaid, December", amountMinor: 60000,
      payers: [{ memberId: ME, amountMinor: 60000 }], shares: [{ memberId: ME, amountMinor: 60000 }] })];
    await fireEvent.press(confirmButton(HEADING));
    expect(await screen.findByText(LINK_MESSAGES.changed)).toBeTruthy();
    expect(server.posts()).toHaveLength(0);
    const fresh = await screen.findByRole("radio", { name: `Eskom prepaid, December, ${R(60000)}, 3 Dec 2026. Paid by you.` });

    await fireEvent.press(fresh);
    await fireEvent.press(screen.getByRole("button", { name: "Review the linked purchase" }));
    expect(await screen.findByText("It was for you alone: nobody owes anything for it.")).toBeTruthy();
    await fireEvent.press(confirmButton(`Link ${R(60000)} to Electricity`));
    expect(await screen.findByText(`Saved: Link ${R(60000)} to Electricity.`)).toBeTruthy();
    expect(server.posts().map((c) => c.body.amountMinor)).toEqual([60000]);
  });

  test("offline: nothing is read or sent, and it can't start", async () => {
    const server = planServer(bill());
    server.state.expenses = [expense()];
    await mount(server);
    await opened(server, "Electricity");
    await linking(LINK, ESKOM);
    await connection(false);
    await fireEvent.press(confirmButton(HEADING));
    expect(await screen.findByText(MESSAGES.offline)).toBeTruthy();
    expect(server.posts()).toHaveLength(0);
    expect(reads(server)).toEqual([LIST, ONE]);
    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: LINK })).toBeDisabled();
  });

  test("older purchases a page at a time, from where the last page ended", async () => {
    const server = planServer(bill());
    const theirs = Array.from({ length: 30 }, (_, i) =>
      expense({ id: `44444444-4444-4444-8444-${String(0x900 + i).padStart(12, "0")}`, payers: [{ memberId: BOB, amountMinor: 50000 }] }));
    server.state.expenses = [...theirs, expense()];
    await mount(server);
    await opened(server, "Electricity");
    await fireEvent.press(screen.getByRole("button", { name: LINK }));
    expect(await screen.findByText("Not shown: 30 you didn't pay.")).toBeTruthy();
    expect(screen.getByText("Checked the 30 newest of the group's expenses.")).toBeTruthy();
    expect(screen.getByText(LINK_MESSAGES.none)).toBeTruthy();

    await fireEvent.press(screen.getByRole("button", { name: LINK_MESSAGES.more }));
    expect(await screen.findByRole("radio", { name: ESKOM })).toBeTruthy();
    expect(screen.getByText("Checked the 31 newest of the group's expenses, which is all of them.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: LINK_MESSAGES.more })).toBeNull();
    expect(reads(server)).toEqual([LIST, `/groups/${G}/expenses?cursor=30&limit=30`]);
  });
});
