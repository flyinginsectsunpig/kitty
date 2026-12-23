import { createLedgerClient } from "@kitty/api-client";
import { PLAN_DRAFT_MESSAGES as M, parsePlanCard, planDraftOf, type PlainDraft, type PlanDraftReview, type PlanDraftState } from "@kitty/core";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { revalidatePath } from "next/cache";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { confirmPlanDraftAction, reviewPlanDraftAction } from "@/app/plain-entry/actions";
import { PlainEntry } from "@/components/PlainEntry";
import { PlanDraftCard, PlanDraftPanel } from "@/components/plans/PlanDraftCard";
import { getLedger } from "@/lib/ledger";

vi.mock("server-only", () => ({}));
vi.mock("@/auth/token", () => ({ getAccessToken: async () => "tok-1" }));
vi.mock("@/lib/ledger", () => ({ getLedger: vi.fn(), problemCode: () => "unexpected" }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const G = "11111111-1111-4111-8111-111111111111";
const ME = "c0000000-0000-4000-8000-000000000001";
const SAM = "c0000000-0000-4000-8000-000000000002";
const POT = "aaaaaaaa-0000-4000-8000-000000000001";
const LIST = "aaaaaaaa-0000-4000-8000-000000000002";

const billPlan = { kind: "bill", action: "create", planId: null, title: "Water", currency: "ZAR", amountMinor: 35000, dueOn: "2026-12-25", custody: null, item: null };
const potPlan = { kind: "pot", action: "contribute", planId: POT, title: "Holiday", currency: "ZAR", amountMinor: 50000, dueOn: null, custody: "members", item: null };
const listPlan = { kind: "list", action: "add_item", planId: LIST, title: "Woolies", currency: null, amountMinor: null, dueOn: null, custody: null, item: { text: "bread", quantity: 2 } };

const card = (plan: unknown, over: Partial<PlainDraft> = {}): PlainDraft => ({
  intent: "planning", groupId: G, planningMemberId: ME, planning: null, plan, issues: [], members: [], groups: [{ id: G, name: "Flat 4B" }], parsed: null, ...over,
});

const GROUP = {
  id: G, name: "Flat 4B", baseCurrency: "ZAR", colour: null, kind: "household", coordinatorMemberId: null,
  members: [
    { id: ME, displayName: "Thandi", userId: "u1", isPlaceholder: false, paymentDetails: "FNB 123456" },
    { id: SAM, displayName: "Sam", userId: "u2", isPlaceholder: false, paymentDetails: "Capitec 987654" },
  ],
};
const pot = { id: POT, kind: "pot", title: "Holiday", category: "other", targetMinor: 200000, usedMinor: 0, remainingMinor: 200000, dueOn: null, monthly: false,
  estimated: false, claimedBy: null, holderId: null, closed: false, custody: "members", pledgedMinor: 0, askPerMemberMinor: null, askLeftMinor: null,
  budgetPeriod: null, budgetEndsOn: null };
const potDetail = { version: 7, currency: "ZAR", month: "2026-12", meId: ME, plan: pot, activity: [], missingRates: 0, items: null };

type Call = { method: string; path: string; key: string | null; body: unknown };
type Reply = { status: number; body?: unknown };
type Route = (body: unknown) => Reply | Promise<Reply>;

/** A ledger client over a fake network, as one signed-in person: "METHOD /path" routes, anything else 404. */
function ledgerFor(routes: Record<string, Route>) {
  const calls: Call[] = [];
  const client = createLedgerClient("http://ledger.test", async () => "tok-1", async (req) => {
    const path = new URL(req.url).pathname;
    const text = req.method === "GET" ? "" : await req.clone().text();
    const body = text ? JSON.parse(text) : undefined;
    calls.push({ method: req.method, path, key: req.headers.get("Idempotency-Key"), body });
    const reply = (await routes[`${req.method} ${path}`]?.(body)) ?? { status: 404, body: { code: "not_found" } };
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
  });
  return { client, calls, writes: () => calls.filter((c) => c.method !== "GET") };
}

/** The ledger every server action reads and writes with. */
function ledgerAs(routes: Record<string, Route>) {
  const ledger = ledgerFor(routes);
  vi.mocked(getLedger).mockResolvedValue(ledger.client);
  return ledger;
}

const groupRoutes = (over: Record<string, Route> = {}) => ({
  "GET /me": () => ({ status: 200, body: { id: "u1", displayName: "Thandi", email: null } }),
  [`GET /groups/${G}`]: () => ({ status: 200, body: GROUP }),
  [`GET /groups/${G}/plans/${POT}`]: () => ({ status: 200, body: potDetail }),
  [`GET /groups/${G}/plans`]: () => ({ status: 200, body: { version: 4, currency: "ZAR", month: "2026-12", household: true, coordinatorId: null, meId: ME, plans: [pot], missingRates: 0 } }),
  ...over,
});

const html = (el: ReactElement) => renderToStaticMarkup(el).replace(/\s+/g, " ");
const noop = () => {};

beforeEach(() => {
  vi.mocked(getLedger).mockReset();
  vi.mocked(revalidatePath).mockClear();
});

describe("the server actions: core's review and confirm, as the signed-in person", () => {
  test("review reads the group as it is now and writes nothing; the ticket carries one operation ID and the version read", async () => {
    const ledger = ledgerAs(groupRoutes());
    const r = await reviewPlanDraftAction(card(potPlan));
    if (!r.ok) throw new Error(r.message);
    expect(r.review.ticket).toMatchObject({ groupId: G, memberId: ME, version: 7, card: potPlan });
    expect(r.review.ticket.operationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(ledger.writes()).toEqual([]);
    // Nothing private about the group goes back to the page: only its name.
    expect(JSON.stringify(r)).not.toMatch(/FNB|Capitec|Sam/);
  });

  test("a revoked member, or a draft that isn't one, is refused", async () => {
    ledgerAs(groupRoutes({ [`GET /groups/${G}`]: () => ({ status: 200, body: { ...GROUP, members: GROUP.members.slice(1) } }) }));
    expect(await reviewPlanDraftAction(card(potPlan))).toEqual({ ok: false, reason: "gone", message: M.gone });
    expect(await reviewPlanDraftAction({ intent: "planning", plan: potPlan })).toEqual({ ok: false, reason: "invalid", message: M.invalid });
    expect(await reviewPlanDraftAction("nonsense")).toEqual({ ok: false, reason: "invalid", message: M.invalid });
  });

  test("confirm sends the reviewed request once, with its operation ID as ID and key, then refreshes the pages that show plans", async () => {
    const ledger = ledgerAs(groupRoutes({ [`POST /groups/${G}/plans/${POT}/contributions`]: () => ({ status: 200, body: potDetail }) }));
    const r = await reviewPlanDraftAction(card(potPlan));
    if (!r.ok) throw new Error(r.message);
    const outcome = await confirmPlanDraftAction(r.review.ticket, false);
    expect(outcome).toMatchObject({ kind: "done", groupId: G, planId: POT });
    const op = r.review.ticket.operationId;
    expect(ledger.writes()).toEqual([{ method: "POST", path: `/groups/${G}/plans/${POT}/contributions`, key: op, body: { id: op, version: 7, amountMinor: 50000 } }]);
    expect(revalidatePath).toHaveBeenCalledWith("/plans");
    expect(revalidatePath).toHaveBeenCalledWith(`/groups/${G}`, "layout");
  });

  test("a new bill opens as the plan made with the operation ID", async () => {
    const made = (body: unknown) => ({ ...pot, id: (body as { id: string }).id, kind: "bill", title: "Water", targetMinor: 35000, dueOn: "2026-12-25", custody: null });
    ledgerAs(groupRoutes({ [`POST /groups/${G}/plans`]: (body) => ({ status: 201, body: { ...potDetail, plan: made(body) } }) }));
    const r = await reviewPlanDraftAction(card(billPlan));
    if (!r.ok) throw new Error(r.message);
    expect(await confirmPlanDraftAction(r.review.ticket, false)).toMatchObject({ kind: "done", planId: r.review.ticket.operationId });
  });

  test("a ticket changed in the browser, or a retry flag that isn't one, sends nothing", async () => {
    const ledger = ledgerAs(groupRoutes());
    const r = await reviewPlanDraftAction(card(potPlan));
    if (!r.ok) throw new Error(r.message);
    expect(await confirmPlanDraftAction({ ...r.review.ticket, card: { ...potPlan, amountMinor: "50000" } }, false)).toEqual({ kind: "refused", message: M.invalid });
    expect(await confirmPlanDraftAction(r.review.ticket, "yes")).toEqual({ kind: "refused", message: M.invalid });
    expect(ledger.writes()).toEqual([]);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  test("a board changed since the review is stale, never written over", async () => {
    ledgerAs(groupRoutes({ [`POST /groups/${G}/plans/${LIST}/items`]: () => ({ status: 409, body: { code: "plan_changed" } }) }));
    const ticket = { groupId: G, memberId: ME, operationId: "dddddddd-0000-4000-8000-000000000001", version: 3, card: listPlan };
    expect(await confirmPlanDraftAction(ticket, false)).toEqual({ kind: "stale", message: M.stale });
  });

  describe("requests at the same time are never answered for each other", () => {
    const OP = "dddddddd-0000-4000-8000-000000000002";
    const ticket = { groupId: G, memberId: ME, operationId: OP, version: 7, card: potPlan };
    const contribute = `POST /groups/${G}/plans/${POT}/contributions`;
    const asSam = { "GET /me": () => ({ status: 200, body: { id: "u2", displayName: "Sam", email: null } }) };

    function hold() {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      return { release, after: (reply: Reply) => async () => (await held, reply) };
    }

    test("someone else sending this ticket while it's out is checked as themselves: refused, nothing sent, nothing refreshed for it", async () => {
      const h = hold();
      const thandi = ledgerFor(groupRoutes({ [contribute]: h.after({ status: 200, body: potDetail }) }));
      const sam = ledgerFor(groupRoutes({ ...asSam, [contribute]: () => ({ status: 200, body: { ...potDetail, meId: SAM } }) }));
      vi.mocked(getLedger).mockResolvedValueOnce(thandi.client).mockResolvedValueOnce(sam.client);

      const mine = confirmPlanDraftAction(ticket, false);
      const theirs = confirmPlanDraftAction(ticket, false);
      h.release();
      expect(await theirs).toEqual({ kind: "gone", message: M.gone });
      expect(await mine).toMatchObject({ kind: "done", groupId: G, planId: POT });
      expect(sam.writes()).toEqual([]);
      expect(thandi.writes()).toHaveLength(1);
      expect(revalidatePath).toHaveBeenCalledTimes(2); // once per page, for the one that saved
    });

    test("a changed ticket under the same operation ID is its own request: the ledger's refusal is what it hears, never the first one's save", async () => {
      const h = hold();
      const first = ledgerFor(groupRoutes({ [contribute]: h.after({ status: 200, body: potDetail }) }));
      const changed = ledgerFor(groupRoutes({ [contribute]: () => ({ status: 422, body: { code: "idempotency_key_reused" } }) }));
      vi.mocked(getLedger).mockResolvedValueOnce(first.client).mockResolvedValueOnce(changed.client);

      const sent = confirmPlanDraftAction(ticket, false);
      const other = confirmPlanDraftAction({ ...ticket, card: { ...potPlan, amountMinor: 1 } }, false);
      h.release();
      expect(await other).toEqual({ kind: "refused", message: M.refused });
      expect(await sent).toMatchObject({ kind: "done" });
      expect(changed.writes()).toEqual([{ method: "POST", path: `/groups/${G}/plans/${POT}/contributions`, key: OP, body: { id: OP, version: 7, amountMinor: 1 } }]);
    });

    test("a member removed between the review and Confirm sends nothing", async () => {
      const ledger = ledgerAs(groupRoutes({ [`GET /groups/${G}`]: () => ({ status: 200, body: { ...GROUP, members: GROUP.members.slice(1) } }) }));
      expect(await confirmPlanDraftAction(ticket, true)).toEqual({ kind: "gone", message: M.gone });
      expect(ledger.writes()).toEqual([]);
      expect(revalidatePath).not.toHaveBeenCalled();
    });
  });
});

describe("the card at each step", () => {
  const target = planDraftOf(card(potPlan));
  const review: PlanDraftReview = {
    ticket: { groupId: G, memberId: ME, operationId: "dddddddd-0000-4000-8000-000000000001", version: 7, card: parsePlanCard(potPlan)! },
    groupName: "Flat 4B",
    lines: ["Add to pot · Holiday · R 500,00", "Record only funds you hold. Kitty cannot verify or move them."],
  };
  const at = (state: PlanDraftState, t = target) => html(<PlanDraftPanel target={t} groupName="Flat 4B" state={state} onCheck={noop} onConfirm={noop} onCancel={noop} />);

  test("as drafted: what it is, in exact money, and only Check: no Confirm before a review", () => {
    const shown = at({ step: "draft" });
    expect(shown).toMatch(/Add to pot · Holiday · R\s500,00/);
    expect(shown).toContain("In Flat 4B");
    expect(shown).toContain("Check and confirm");
    expect(shown).not.toContain("Confirm:");
  });

  test("reviewed: Confirm names exactly what it saves", () => {
    expect(at({ step: "review", review })).toContain('aria-label="Confirm: Add to pot · Holiday · R 500,00"');
  });

  test("sending: Confirm and Cancel can't be tapped again", () => {
    const shown = at({ step: "sending", review, retry: false });
    expect(shown).toMatch(/<button[^>]*disabled=""[^>]*>Saving…<\/button>/);
    expect(shown).toMatch(/<button[^>]*disabled=""[^>]*>Cancel<\/button>/);
  });

  test("no answer: only Try again, never a fresh check that could save it twice", () => {
    const shown = at({ step: "uncertain", review, message: M.uncertain });
    expect(shown).toContain(M.uncertain.replace(/'/g, "&#x27;"));
    expect(shown).toContain("Try again");
    expect(shown).not.toContain("Check again");
  });

  test("saved: the plan opens in its group", () => {
    const shown = at({ step: "done", groupId: G, planId: POT, message: "Saved: you added R 500,00 to Holiday." });
    expect(shown).toContain(`href="/groups/${G}/planning?plan=${POT}"`);
    expect(shown).toContain("Open Holiday");
  });

  test("gone or refused: the message, and nothing more to tap but Cancel", () => {
    const shown = at({ step: "problem", message: M.gone, final: true });
    expect(shown).not.toContain("Check again");
    expect(at({ step: "problem", message: M.stale, final: false })).toContain("Check again");
  });

  test("a malformed card says so and offers nothing to save", () => {
    const shown = at({ step: "draft" }, null);
    expect(shown).toContain(M.invalid.replace(/'/g, "&#x27;"));
    expect(shown).not.toContain("Check and confirm");
  });

  test("opening the card asks nothing of the server", () => {
    const review = vi.fn();
    const confirm = vi.fn();
    html(<PlanDraftCard draft={card(listPlan)} groupName="Flat 4B" onDone={noop} onCancel={noop} actions={{ review, confirm }} />);
    expect(review).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("in the sentence box", () => {
  const entry = (draft: PlainDraft) => html(<PlainEntry groupId={G} initial={{ draft, draftId: "abcDEF123_-xyz7890" }} />);

  test("a newer planning card is checked and confirmed on the card", () => {
    const shown = entry(card(listPlan));
    expect(shown).toContain("Add to list · Woolies · bread ×2");
    expect(shown).toContain("Check and confirm");
    expect(shown).not.toContain("Review in Planning");
  });

  test("an older card keeps Review in Planning", () => {
    const legacy = card(undefined, { planning: { kind: "bill", title: "Water", amountMinor: 35000, currency: "ZAR", dueOn: null, itemId: null } });
    delete legacy.plan;
    const shown = entry(legacy);
    expect(shown).toContain("Review in Planning");
    expect(shown).not.toContain("Check and confirm");
  });

  test("a malformed newer card is refused, never shown as the older kind", () => {
    const shown = entry(card({ ...billPlan, amountMinor: 0 }, { planning: { kind: "bill", title: "Water", amountMinor: 0, currency: "ZAR", dueOn: null, itemId: null } }));
    expect(shown).not.toContain("Review in Planning");
    expect(shown).not.toContain("Check and confirm");
  });

  test("expense cards are as before", () => {
    const dinner: PlainDraft = {
      intent: "expense", groupId: G, issues: [], members: [{ id: ME, displayName: "Thandi" }], groups: [{ id: G, name: "Flat 4B" }], parsed: {},
      expense: { description: "Dinner", category: "food", currency: "ZAR", amountMinor: 30000, occurredOn: "2026-12-22", payerMemberId: ME, split: "equal",
        participants: [{ memberId: ME, name: "me", amountMinor: null }] },
    };
    const shown = entry(dinner);
    expect(shown).toMatch(/Dinner · <span[^>]*>R\s300,00/);
    expect(shown).toContain(">Save<");
  });
});
