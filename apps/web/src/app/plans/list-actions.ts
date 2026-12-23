"use server";

import { createHash, randomUUID } from "node:crypto";
import type { GroupDto, LedgerClient } from "@kitty/api-client";
import { isUuid, planResources, type PlanResource, type PlanResourceDetail, type PlanWrite } from "@kitty/core";
import { revalidatePath } from "next/cache";
import { getLedger } from "@/lib/ledger";
import {
  LIST_MESSAGES as M, RETRY_WINDOW, itemAdd, listContext, nextStep, parseItemDraft, parseListTicket, parseShopDraft, parseShopTicket, reviewShop, sameShop,
  shopDraftMatches, snapshotOf, type ItemField, type ListContext, type ListOutcome, type ListRead, type ListTicket, type ListWrite, type ShopCheck, type ShopOutcome,
  type ShopRequest, type ShopTicket,
} from "@/lib/list-actions";
import { showIn } from "@/lib/plan-actions";
import { localDay } from "@/lib/plan-feed";
import { daysBetween } from "@/lib/start-plan";

/**
 * A list's shopping, on the server, where the ledger's token stays: reading the list again to stay in step, adding an item,
 * ticking or unticking one, and Done shopping's review and confirm. Each takes only what the page sends, reads the list and
 * its group again as the signed-in member, checks it as the ledger would, and answers in Kitty's words, never the ledger's.
 * Nothing is retried on its own.
 */

type Failure = { kind?: unknown; code?: unknown; status?: unknown };
const failureOf = (e: unknown): Failure => (typeof e === "object" && e !== null ? (e as Failure) : {});

/** The group and list a change is for, as the ledger writes IDs, or null for anything but two UUIDs. */
function targetOf(input: { groupId?: unknown; planId?: unknown } | null): { groupId: string; planId: string } | null {
  if (!isUuid(input?.groupId) || !isUuid(input.planId)) return null;
  return { groupId: input.groupId.toLowerCase(), planId: input.planId.toLowerCase() };
}

type Reason = "gone" | "offline" | "failed";
const reasonOf = (e: unknown): Reason => {
  const kind = failureOf(e).kind;
  return kind === "forbidden" || kind === "not-found" ? "gone" : kind === "network" ? "offline" : "failed";
};

async function readGroup(ledger: LedgerClient, groupId: string): Promise<{ ok: true; group: GroupDto } | { ok: false; reason: Reason }> {
  try {
    const { data, response } = await ledger.GET("/groups/{groupId}", { params: { path: { groupId } } });
    if (response.status === 403 || response.status === 404) return { ok: false, reason: "gone" };
    return response.ok && data !== undefined ? { ok: true, group: data } : { ok: false, reason: "failed" };
  } catch {
    return { ok: false, reason: "offline" };
  }
}

async function readDetail(ledger: LedgerClient, groupId: string, planId: string): Promise<{ ok: true; detail: PlanResourceDetail } | { ok: false; reason: Reason }> {
  try {
    return { ok: true, detail: await planResources(ledger, groupId, randomUUID).get(planId) };
  } catch (e) {
    return { ok: false, reason: reasonOf(e) };
  }
}

/** The group's plans this month, for its open budgets. */
async function readPlans(ledger: LedgerClient, groupId: string): Promise<{ ok: true; plans: PlanResource[] } | { ok: false; reason: Reason }> {
  try {
    const list = await planResources(ledger, groupId, randomUUID).list();
    return Array.isArray(list?.plans) ? { ok: true, plans: list.plans } : { ok: false, reason: "failed" };
  } catch (e) {
    return { ok: false, reason: reasonOf(e) };
  }
}

type Fresh = { ok: true; ctx: ListContext; detail: PlanResourceDetail } | { ok: false; reason: Reason | "currency" | "unsupported" };

/** The list and its group, and its plans when asked, all read just now as the caller: only that list, with the caller in its group. */
async function readFresh(ledger: LedgerClient, groupId: string, planId: string, withPlans: boolean): Promise<Fresh> {
  const [detail, group, plans] = await Promise.all([readDetail(ledger, groupId, planId), readGroup(ledger, groupId), withPlans ? readPlans(ledger, groupId) : null]);
  // Gone any way says gone; otherwise the first that failed says why.
  if (!detail.ok && detail.reason === "gone") return detail;
  if (!group.ok && group.reason === "gone") return group;
  if (plans && !plans.ok && plans.reason === "gone") return plans;
  if (!detail.ok) return detail;
  if (!group.ok) return group;
  if (plans && !plans.ok) return plans;
  // A reply about another plan is never acted on as this one.
  if (typeof detail.detail?.plan?.id !== "string" || detail.detail.plan.id.toLowerCase() !== planId) return { ok: false, reason: "failed" };
  const ctx = listContext(groupId, detail.detail, group.group, plans ? plans.plans : null);
  return "problem" in ctx ? { ok: false, reason: ctx.problem } : { ok: true, ctx, detail: detail.detail };
}

const NOT_LISTABLE = { gone: M.gone, currency: M.currency, unsupported: M.gone } as const;

function revalidate(groupId: string) {
  revalidatePath("/plans");
  revalidatePath(`/groups/${groupId}`, "layout");
}

/** The list as it is now, to stay in step with everyone else's changes: read only, as the caller. */
export async function readListItems(raw: unknown): Promise<ListRead> {
  const where = targetOf(raw as { groupId?: unknown; planId?: unknown } | null);
  if (!where) return { ok: false, gone: false, message: M.invalid };
  const read = await readDetail(await getLedger(), where.groupId, where.planId);
  if (!read.ok) return { ok: false, gone: read.reason === "gone", message: read.reason === "gone" ? M.gone : read.reason === "offline" ? M.offline : M.failed };
  const list = read.detail?.plan?.id?.toLowerCase() === where.planId ? snapshotOf(read.detail) : null;
  return list ? { ok: true, list } : { ok: false, gone: false, message: M.failed };
}

// Ticks and adds ---------------------------------------------------------------------------------------------------------

/**
 * The operation ID a tick or an add goes with at `version`: the same for the same ticket at the same version, so a try sent
 * again is the very same request (the ledger answers it as before), and a try at a newer version a new one. Shaped as a
 * UUID of RFC 9562's own-use kind, as the ledger takes IDs.
 */
function attemptId(operationId: string, version: number): string {
  const h = createHash("sha256").update(`${operationId}:${version}`).digest("hex");
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Every ID a ticket may have gone with, from the version it was made at to `version`. */
function triesOf(ticket: ListTicket, version: number): Set<string> {
  const tries = new Set<string>();
  for (let v = Math.max(ticket.seen, version - RETRY_WINDOW); v <= version; v++) tries.add(attemptId(ticket.operationId, v));
  return tries;
}

type Built = { write: ListWrite } | { error: string; field: ItemField | null };

/**
 * One tick or add, against the list read just now. Already so, or an earlier try of it there, is done without sending; an
 * item gone or changed back since says so. Otherwise it's sent once, at the version read, with that version's attempt ID:
 * the version lock means no two tries of one ticket can both land.
 */
async function change(where: { groupId: string; planId: string }, ticket: ListTicket, build: (ctx: ListContext) => Built): Promise<ListOutcome> {
  const ledger = await getLedger();
  const fresh = await readFresh(ledger, where.groupId, where.planId, false);
  if (!fresh.ok) {
    if (fresh.reason === "offline" || fresh.reason === "failed") return { kind: "unsent", message: fresh.reason === "offline" ? M.offline : M.failed };
    return { kind: "gone", message: NOT_LISTABLE[fresh.reason] };
  }
  const { ctx, detail } = fresh;
  if (ctx.list.closed) return { kind: "refused", message: M.closed, list: ctx.list };
  const built = build(ctx);
  if ("error" in built) return { kind: "refused", message: built.error, field: built.field };
  const step = nextStep(detail, built.write, triesOf(ticket, ctx.list.version));
  if (step.kind === "conflict") return { kind: "conflict", list: ctx.list, message: step.message };
  if (step.kind === "done") {
    revalidate(where.groupId);
    return { kind: "done", list: ctx.list };
  }
  return sendChange(ledger, where, ticket, ctx.list.version, built.write);
}

async function sendChange(ledger: LedgerClient, where: { groupId: string; planId: string }, ticket: ListTicket, version: number, write: ListWrite): Promise<ListOutcome> {
  const id = attemptId(ticket.operationId, version);
  let request: PlanWrite;
  try {
    const plans = planResources(ledger, where.groupId, () => id);
    request = write.kind === "add"
      ? plans.addItem(where.planId, { ...write.add, version, id })
      : plans.tickItem(where.planId, write.itemId, { version, ticked: write.ticked, id });
  } catch {
    return { kind: "refused", message: M.invalid }; // built from checked IDs, so never: nothing was sent
  }

  try {
    const list = snapshotOf(await request.send());
    revalidate(where.groupId);
    return { kind: "done", list };
  } catch (e) {
    const x = failureOf(e);
    switch (x.kind) {
      case "conflict":
        if (x.code === "request_in_progress") return { kind: "uncertain", message: M.busy };
        // The list moved on first, or this very try was there already: read back to tell which.
        return readBack(ledger, where, ticket, write);
      case "forbidden":
      case "not-found":
        return { kind: "gone", message: M.gone };
      case "http":
        // Only the ledger checking it and refusing it is definite; a 2xx without a body, a 5xx, 401, 408 or 429 isn't.
        if (x.status === 400 || x.status === 422) return { kind: "refused", message: M.refused };
        return { kind: "uncertain", message: M.uncertain };
      default:
        return { kind: "uncertain", message: M.uncertain };
    }
  }
}

async function readBack(ledger: LedgerClient, where: { groupId: string; planId: string }, ticket: ListTicket, write: ListWrite): Promise<ListOutcome> {
  const read = await readDetail(ledger, where.groupId, where.planId);
  const list = read.ok ? snapshotOf(read.detail) : null;
  if (!read.ok || list === null) return !read.ok && read.reason === "gone" ? { kind: "gone", message: M.gone } : { kind: "uncertain", message: M.uncertain };
  const step = nextStep(read.detail, write, triesOf(ticket, list.version));
  if (step.kind === "done") {
    revalidate(where.groupId);
    return { kind: "done", list };
  }
  return { kind: "conflict", list, message: step.kind === "conflict" ? step.message : M.listChanged };
}

/** Ticks or unticks one item, to the state wanted: `ticket` is the tick's, made in the browser and the same for every try. */
export async function tickListItem(raw: unknown): Promise<ListOutcome> {
  const input = raw as { groupId?: unknown; planId?: unknown; itemId?: unknown; ticked?: unknown; ticket?: unknown } | null;
  const where = targetOf(input);
  const ticket = parseListTicket(input?.ticket);
  if (!where || !ticket || !isUuid(input?.itemId) || typeof input.ticked !== "boolean") return { kind: "refused", message: M.invalid };
  const write: ListWrite = { kind: "tick", itemId: input.itemId.toLowerCase(), ticked: input.ticked };
  return change(where, ticket, () => ({ write }));
}

/** Adds one item, checked against the ledger's limits in the list's currency: `ticket` is the add's, the same for every try. */
export async function addListItem(raw: unknown): Promise<ListOutcome> {
  const input = raw as { groupId?: unknown; planId?: unknown; draft?: unknown; ticket?: unknown } | null;
  const where = targetOf(input);
  const draft = parseItemDraft(input?.draft);
  const ticket = parseListTicket(input?.ticket);
  if (!where || !draft || !ticket) return { kind: "refused", message: M.invalid };
  return change(where, ticket, (ctx) => {
    const checked = itemAdd(draft, ctx.currency);
    return checked.ok ? { write: { kind: "add", add: checked.add } } : { error: checked.error, field: checked.field };
  });
}

// Done shopping ----------------------------------------------------------------------------------------------------------

/**
 * Checks a shop against the list, its group and its budgets read just now, and makes the summary to confirm: exactly the
 * items ticked now, which must be the ones the shopper saw ticked, the total, each person's part and the budget it counts
 * in. The operation ID is made here, once, and kept by the page with it.
 */
export async function reviewListCheckout(raw: unknown): Promise<ShopCheck> {
  const input = raw as { groupId?: unknown; planId?: unknown; draft?: unknown } | null;
  const where = targetOf(input);
  const draft = parseShopDraft(input?.draft);
  if (!where || !draft) return { ok: false, message: M.invalid };

  const ledger = await getLedger();
  const fresh = await readFresh(ledger, where.groupId, where.planId, true);
  if (!fresh.ok) {
    if (fresh.reason === "offline" || fresh.reason === "failed") return { ok: false, message: fresh.reason === "offline" ? M.offline : M.failed };
    return { ok: false, gone: true, message: NOT_LISTABLE[fresh.reason] };
  }
  const { ctx } = fresh;
  if (ctx.list.closed) return { ok: false, gone: true, message: M.closed };
  const today = localDay(new Date());
  const reviewed = reviewShop(ctx, draft, today);
  if (!reviewed.ok) return { ok: false, message: reviewed.error, field: reviewed.field, list: ctx.list };
  const ticket: ShopTicket = { operationId: randomUUID(), ...where, version: ctx.list.version, today, request: reviewed.request };
  return { ok: true, review: { ...reviewed.shown, ticket }, list: ctx.list };
}

/**
 * Sends a confirmed shop: the draft as it was reviewed, its ticket, and whether it went before without an answer. The first
 * time, the list must be as it was reviewed, its version, its ticked items and its people, or it's checked again. A retry
 * is the very request reviewed, with the same operation ID, whatever the list says now. Once the ledger confirms it, the
 * pages that show it, its budget's figures included, are read again.
 */
export async function confirmListCheckout(raw: unknown): Promise<ShopOutcome> {
  const input = raw as { groupId?: unknown; planId?: unknown; draft?: unknown; ticket?: unknown; retry?: unknown } | null;
  const where = targetOf(input);
  const draft = parseShopDraft(input?.draft);
  const ticket = parseShopTicket(input?.ticket);
  const retry = input?.retry;
  if (!where || !draft || !ticket || typeof retry !== "boolean") return { kind: "refused", message: M.invalid };
  // A ticket is for one list in one group: never another's.
  if (ticket.groupId !== where.groupId || ticket.planId !== where.planId) return { kind: "refused", message: M.invalid };
  // Reviewed on another day, give or take the time zones: review again. A retry keeps the day it was reviewed on.
  if (!retry && Math.abs(daysBetween(ticket.today, localDay(new Date()))) > 1) return { kind: "stale", message: M.stale, list: null };

  const ledger = await getLedger();
  // A retry doesn't need the budgets: it's sent as it was.
  const fresh = await readFresh(ledger, where.groupId, where.planId, !retry);
  if (!fresh.ok) {
    if (fresh.reason === "offline" || fresh.reason === "failed") {
      // Not sent this time; one that went before without an answer still has none.
      return retry ? { kind: "uncertain", message: M.shopUncertain } : { kind: "unsent", message: fresh.reason === "offline" ? M.offline : M.failed };
    }
    return { kind: "gone", message: NOT_LISTABLE[fresh.reason] };
  }
  const { ctx } = fresh;
  if (!shopDraftMatches(ctx.currency, draft, ticket.request)) return { kind: "refused", message: M.invalid };

  let request: ShopRequest;
  if (retry) {
    request = ticket.request;
  } else {
    if (ctx.list.closed) return { kind: "gone", message: M.closed };
    if (ctx.list.version !== ticket.version) return { kind: "stale", message: M.stale, list: ctx.list };
    // The same version, but the group's people or budgets may have changed: the request must be the one reviewed.
    const again = reviewShop(ctx, draft, ticket.today);
    if (!again.ok || !sameShop(again.request, ticket.request)) return { kind: "stale", message: M.stale, list: ctx.list };
    request = again.request;
  }

  const result = await sendShop(ledger, ctx, ticket, request);
  if (result.kind === "done") revalidate(where.groupId);
  return result;
}

/** What was recorded, in a sentence. */
function recorded(ctx: ListContext, request: ShopRequest): string {
  const amount = showIn(ctx.currency)(request.amountMinor);
  const budget = request.budgetId === null ? null : ctx.budgets?.find((b) => b.id === request.budgetId)?.title ?? "the budget you chose";
  return `Shop recorded: ${amount} for ${ctx.title}${budget ? `, counted against ${budget}` : ""}. Anything not ticked stays on the list.`;
}

/** The checkout, with the ticket's operation ID as its ID and Idempotency-Key, and what its answer means. */
async function sendShop(ledger: LedgerClient, ctx: ListContext, ticket: ShopTicket, request: ShopRequest): Promise<ShopOutcome> {
  let write: PlanWrite;
  try {
    write = planResources(ledger, ticket.groupId, () => ticket.operationId).checkout(ticket.planId, { ...request, id: ticket.operationId });
  } catch {
    return { kind: "refused", message: M.invalid }; // built from a checked ticket, so never: nothing was sent
  }

  try {
    const list = snapshotOf(await write.send());
    return { kind: "done", message: recorded(ctx, request), list };
  } catch (e) {
    const x = failureOf(e);
    switch (x.kind) {
      case "conflict":
        if (x.code === "request_in_progress") return { kind: "uncertain", message: M.busy };
        // The list moved on: someone else's change, or this very shop landed after an answer that never came.
        return landed(ledger, ctx, ticket, request);
      case "forbidden":
      case "not-found":
        return { kind: "gone", message: M.gone };
      case "http":
        if (x.status === 400 || x.status === 422) return { kind: "refused", message: M.refused };
        return { kind: "uncertain", message: M.shopUncertain };
      default:
        return { kind: "uncertain", message: M.shopUncertain };
    }
  }
}

/** A conflict may be this very shop having landed earlier: the list's entries are looked through for its ID. */
async function landed(ledger: LedgerClient, ctx: ListContext, ticket: ShopTicket, request: ShopRequest): Promise<ShopOutcome> {
  const read = await readDetail(ledger, ticket.groupId, ticket.planId);
  if (!read.ok) return read.reason === "gone" ? { kind: "gone", message: M.gone } : { kind: "uncertain", message: M.shopUncertain };
  const list = snapshotOf(read.detail);
  const activity = Array.isArray(read.detail?.activity) ? read.detail.activity : [];
  if (activity.some((e) => typeof e?.id === "string" && e.id.toLowerCase() === ticket.operationId)) return { kind: "done", message: recorded(ctx, request), list };
  return { kind: "stale", message: M.stale, list };
}
