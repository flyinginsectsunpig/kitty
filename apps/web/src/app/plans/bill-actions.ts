"use server";

import { randomUUID } from "node:crypto";
import type { GroupDto, LedgerClient } from "@kitty/api-client";
import { isUuid, planResources, type PlanResourceDetail } from "@kitty/core";
import { revalidatePath } from "next/cache";
import {
  BILL_MESSAGES as M, billCommand, billContext, billDraftMatches, billSaved, billSavedWords, parseBillDraft, parseBillTicket, reviewBill, sameBillRequest,
  type BillCheck, type BillContext, type BillOutcome, type BillTicket,
} from "@/lib/bill-actions";
import { getLedger } from "@/lib/ledger";

/**
 * A bill's claim, release and confirmed total, on the server, where the ledger's token stays. Both steps take only what the
 * page sends, read the bill and its group again as the signed-in member, check it again as the ledger would, and answer in
 * Kitty's words, never the ledger's. Each goes as the ledger's own PlanCommand to POST /groups/{groupId}/planning, keyed
 * by the operation ID made at review. Nothing is retried on its own.
 */

type Failure = { kind?: unknown };
const failureOf = (e: unknown): Failure => (typeof e === "object" && e !== null ? (e as Failure) : {});

/** The group and bill an action is for, as the ledger writes IDs, or null for anything but two UUIDs. */
function targetOf(input: { groupId?: unknown; planId?: unknown } | null): { groupId: string; planId: string } | null {
  if (!isUuid(input?.groupId) || !isUuid(input.planId)) return null;
  return { groupId: input.groupId.toLowerCase(), planId: input.planId.toLowerCase() };
}

type Reason = "gone" | "offline" | "failed";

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
    const kind = failureOf(e).kind;
    return { ok: false, reason: kind === "forbidden" || kind === "not-found" ? "gone" : kind === "network" ? "offline" : "failed" };
  }
}

type Fresh = { ok: true; ctx: BillContext } | { ok: false; reason: Reason | "currency" | "unsupported" };

/** The bill and its group, both read just now as the caller: only that bill, in that group, with the caller in it. */
async function readFresh(ledger: LedgerClient, groupId: string, planId: string): Promise<Fresh> {
  const [detail, group] = await Promise.all([readDetail(ledger, groupId, planId), readGroup(ledger, groupId)]);
  // Gone either way says gone; otherwise the first that failed says why.
  if (!detail.ok && detail.reason === "gone") return detail;
  if (!group.ok && group.reason === "gone") return group;
  if (!detail.ok) return detail;
  if (!group.ok) return group;
  // A reply about another plan is never acted on as this one.
  if (typeof detail.detail?.plan?.id !== "string" || detail.detail.plan.id.toLowerCase() !== planId) return { ok: false, reason: "failed" };
  const ctx = billContext(groupId, detail.detail, group.group);
  return "problem" in ctx ? { ok: false, reason: ctx.problem } : { ok: true, ctx };
}

const NOT_ACTIONABLE = { gone: M.gone, currency: M.currency, unsupported: M.unavailable } as const;

function revalidate(groupId: string) {
  revalidatePath("/plans");
  revalidatePath(`/groups/${groupId}`, "layout");
}

/**
 * Checks a claim, a release or a total against the bill and its group read just now, and makes the summary to confirm:
 * what it does, and a total's exact figures in the group's currency. The operation ID is made here, once, and kept by the
 * page with it.
 */
export async function reviewBillAction(raw: unknown): Promise<BillCheck> {
  const input = raw as { groupId?: unknown; planId?: unknown; draft?: unknown } | null;
  const where = targetOf(input);
  const draft = parseBillDraft(input?.draft);
  if (!where || !draft) return { ok: false, message: M.invalid };

  const ledger = await getLedger();
  const fresh = await readFresh(ledger, where.groupId, where.planId);
  if (!fresh.ok) {
    if (fresh.reason === "offline" || fresh.reason === "failed") return { ok: false, message: fresh.reason === "offline" ? M.offline : M.failed };
    return { ok: false, gone: true, message: NOT_ACTIONABLE[fresh.reason] };
  }
  const reviewed = reviewBill(fresh.ctx, draft);
  if (!reviewed.ok) return { ok: false, message: reviewed.error, field: reviewed.field };
  const ticket: BillTicket = { operationId: randomUUID(), ...where, request: reviewed.request };
  return { ok: true, review: { ...reviewed.shown, ticket } };
}

/**
 * Sends a confirmed claim, release or total: the draft as it was reviewed, its ticket, and whether it went before without an
 * answer. Either way the bill and its group are read again: someone no longer in it, or a bill gone, sends nothing. The
 * first time, it must still be the very request reviewed, at the same version and month, still the caller's to make, or
 * it's reviewed again. A retry is the very request reviewed, with the same operation ID, whatever the bill says now: it may
 * have moved on because of this one. Once the ledger answers with the change, the pages that show it are refreshed.
 */
export async function confirmBillAction(raw: unknown): Promise<BillOutcome> {
  const input = raw as { groupId?: unknown; planId?: unknown; draft?: unknown; ticket?: unknown; retry?: unknown } | null;
  const where = targetOf(input);
  const draft = parseBillDraft(input?.draft);
  const ticket = parseBillTicket(input?.ticket);
  const retry = input?.retry;
  if (!where || !draft || !ticket || typeof retry !== "boolean") return { kind: "refused", message: M.invalid };
  // A ticket is for one bill in one group: never another's.
  if (ticket.groupId !== where.groupId || ticket.planId !== where.planId) return { kind: "refused", message: M.invalid };

  const ledger = await getLedger();
  const fresh = await readFresh(ledger, where.groupId, where.planId);
  if (!fresh.ok) {
    if (fresh.reason === "offline" || fresh.reason === "failed") {
      // Not sent this time; one that went before without an answer still has none.
      return retry ? { kind: "uncertain", message: M.uncertain } : { kind: "unsent", message: fresh.reason === "offline" ? M.offline : M.failed };
    }
    return { kind: "gone", message: NOT_ACTIONABLE[fresh.reason] };
  }
  const ctx = fresh.ctx;
  if (!billDraftMatches(ctx.currency, draft, ticket.request)) return { kind: "refused", message: M.invalid };

  if (!retry) {
    // The same version, but the coordinator may have changed, or what's paid: the request must be the one reviewed.
    const again = reviewBill(ctx, draft);
    if (!again.ok || !sameBillRequest(again.request, ticket.request)) return { kind: "stale", message: M.stale };
  }

  const result = await send(ledger, ctx, ticket, retry);
  if (result.kind === "done" || result.kind === "unconfirmed") revalidate(where.groupId);
  return result;
}

/** One PlanCommand, with the ticket's operation ID as its ID and Idempotency-Key, and what its answer means. */
async function send(ledger: LedgerClient, ctx: BillContext, ticket: BillTicket, retry: boolean): Promise<BillOutcome> {
  const done: BillOutcome = { kind: "done", message: billSavedWords(ctx, ticket.request) };
  let reply: { data?: unknown; error?: unknown; response: Response };
  try {
    reply = await ledger.POST("/groups/{groupId}/planning", {
      params: { path: { groupId: ticket.groupId } },
      headers: { "Idempotency-Key": ticket.operationId },
      body: billCommand(ticket),
    });
  } catch {
    return { kind: "uncertain", message: M.uncertain };
  }

  const { data, error, response } = reply;
  const status = response.status;
  if (response.ok && data) return billSaved(data, ticket, ctx.meId) ? done : { kind: "unconfirmed", message: M.unconfirmed };
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  if (status === 409) {
    if (code === "request_in_progress") return { kind: "uncertain", message: M.busy };
    // The bill moved on: someone else's change, or this very one landed after an answer that never came.
    return retry ? landed(ledger, ticket, done) : { kind: "stale", message: M.stale };
  }
  if (status === 403 || status === 404) return { kind: "gone", message: M.gone };
  // Only the ledger checking it and refusing it is definite. A 2xx without a body, the server failing, a 401, 408 or 429
  // may have committed or wasn't looked at: none of those lets go of it.
  if (status === 400 || status === 422) return { kind: "refused", message: M.refused };
  return { kind: "uncertain", message: M.uncertain };
}

/**
 * A retry's conflict may be this very command having landed earlier: the ledger keeps each operation's ID as its entry's,
 * so the bill is read back and looked through for it before calling it anything else.
 */
async function landed(ledger: LedgerClient, ticket: BillTicket, done: BillOutcome): Promise<BillOutcome> {
  const read = await readDetail(ledger, ticket.groupId, ticket.planId);
  if (!read.ok) return read.reason === "gone" ? { kind: "gone", message: M.gone } : { kind: "uncertain", message: M.uncertain };
  const activity = Array.isArray(read.detail?.activity) ? read.detail.activity : [];
  return activity.some((e) => typeof e?.id === "string" && e.id.toLowerCase() === ticket.operationId) ? done : { kind: "stale", message: M.stale };
}
