"use server";

import { randomUUID } from "node:crypto";
import type { GroupDto, LedgerClient } from "@kitty/api-client";
import { isUuid, planResources, type PlanResourceDetail, type PlanWrite } from "@kitty/core";
import { revalidatePath } from "next/cache";
import { getLedger } from "@/lib/ledger";
import {
  ACTION_MESSAGES as M, actionContext, draftMatches, parseActionTicket, parseDraft, reviewAction, sameRequest, showIn, type ActionCheck, type ActionContext,
  type ActionOutcome, type ActionRequest, type ActionTicket,
} from "@/lib/plan-actions";
import { localDay } from "@/lib/plan-feed";
import { daysBetween } from "@/lib/start-plan";

/**
 * A pot's or bill's money actions, on the server, where the ledger's token stays. Both steps take only what the page sends,
 * read the plan and its group again as the signed-in member, check it again as the ledger would, and answer in Kitty's
 * words, never the ledger's. Nothing is retried on its own.
 */

type Failure = { kind?: unknown; code?: unknown; status?: unknown };
const failureOf = (e: unknown): Failure => (typeof e === "object" && e !== null ? (e as Failure) : {});

/** The group and plan an action is for, as the ledger writes IDs, or null for anything but two UUIDs. */
function targetOf(input: { groupId?: unknown; planId?: unknown } | null): { groupId: string; planId: string } | null {
  if (!isUuid(input?.groupId) || !isUuid(input.planId)) return null;
  return { groupId: input.groupId.toLowerCase(), planId: input.planId.toLowerCase() };
}

type Fresh = { ok: true; ctx: ActionContext } | { ok: false; reason: "gone" | "currency" | "unsupported" | "offline" | "failed" };

type GroupRead = { ok: true; group: GroupDto } | { ok: false; reason: "gone" | "offline" | "failed" };

async function readGroup(ledger: LedgerClient, groupId: string): Promise<GroupRead> {
  try {
    const { data, response } = await ledger.GET("/groups/{groupId}", { params: { path: { groupId } } });
    if (response.status === 403 || response.status === 404) return { ok: false, reason: "gone" };
    return response.ok && data !== undefined ? { ok: true, group: data } : { ok: false, reason: "failed" };
  } catch {
    return { ok: false, reason: "offline" };
  }
}

type DetailRead = { ok: true; detail: PlanResourceDetail } | { ok: false; reason: "gone" | "offline" | "failed" };

async function readDetail(ledger: LedgerClient, groupId: string, planId: string): Promise<DetailRead> {
  try {
    return { ok: true, detail: await planResources(ledger, groupId, randomUUID).get(planId) };
  } catch (e) {
    const kind = failureOf(e).kind;
    return { ok: false, reason: kind === "forbidden" || kind === "not-found" ? "gone" : kind === "network" ? "offline" : "failed" };
  }
}

/** The plan and its group, both read just now as the caller: only that plan, in that group, with the caller in it. */
async function readFresh(ledger: LedgerClient, groupId: string, planId: string): Promise<Fresh> {
  const [detail, group] = await Promise.all([readDetail(ledger, groupId, planId), readGroup(ledger, groupId)]);
  // Gone either way says gone; otherwise the first that failed says why.
  if (!detail.ok && detail.reason === "gone") return detail;
  if (!group.ok && group.reason === "gone") return group;
  if (!detail.ok) return detail;
  if (!group.ok) return group;
  // A reply about another plan is never acted on as this one.
  if (typeof detail.detail?.plan?.id !== "string" || detail.detail.plan.id.toLowerCase() !== planId) return { ok: false, reason: "failed" };
  const ctx = actionContext(groupId, detail.detail, group.group);
  return "problem" in ctx ? { ok: false, reason: ctx.problem } : { ok: true, ctx };
}

const NOT_ACTIONABLE = { gone: M.gone, currency: M.currency, unsupported: M.unavailable } as const;

/**
 * Checks a draft against the plan read just now and makes the summary to confirm: every amount exactly as it'll be kept,
 * each person's part, and what it does to who owes whom. The operation ID is made here, once, and kept by the page with it.
 */
export async function reviewPlanAction(raw: unknown): Promise<ActionCheck> {
  const input = raw as { groupId?: unknown; planId?: unknown; draft?: unknown } | null;
  const where = targetOf(input);
  const draft = parseDraft(input?.draft);
  if (!where || !draft) return { ok: false, message: M.invalid };

  const ledger = await getLedger();
  const fresh = await readFresh(ledger, where.groupId, where.planId);
  if (!fresh.ok) {
    if (fresh.reason === "offline" || fresh.reason === "failed") return { ok: false, message: fresh.reason === "offline" ? M.offline : M.failed };
    return { ok: false, gone: true, message: NOT_ACTIONABLE[fresh.reason] };
  }
  const today = localDay(new Date());
  const reviewed = reviewAction(fresh.ctx, draft, today);
  if (!reviewed.ok) return { ok: false, message: reviewed.error, field: reviewed.field };
  const ticket: ActionTicket = { operationId: randomUUID(), ...where, version: fresh.ctx.version, today, request: reviewed.request };
  return { ok: true, review: { ...reviewed.shown, ticket } };
}

/**
 * Sends a confirmed action: the draft as it was reviewed, its ticket, and whether it went before without an answer. The
 * first time, the plan is read again and must be as it was reviewed, its version and its people, or it's reviewed again.
 * A retry is the very request reviewed, with the same operation ID, whatever the plan says now: it may have moved on
 * because of this one. Once the ledger confirms it, the pages that show it are refreshed.
 */
export async function confirmPlanAction(raw: unknown): Promise<ActionOutcome> {
  const input = raw as { groupId?: unknown; planId?: unknown; draft?: unknown; ticket?: unknown; retry?: unknown } | null;
  const where = targetOf(input);
  const draft = parseDraft(input?.draft);
  const ticket = parseActionTicket(input?.ticket);
  const retry = input?.retry;
  if (!where || !draft || !ticket || typeof retry !== "boolean") return { kind: "refused", message: M.invalid };
  // A ticket is for one plan in one group: never another's.
  if (ticket.groupId !== where.groupId || ticket.planId !== where.planId) return { kind: "refused", message: M.invalid };
  // Reviewed on another day, give or take the time zones: review again. A retry keeps the day it was reviewed on.
  if (!retry && Math.abs(daysBetween(ticket.today, localDay(new Date()))) > 1) return { kind: "stale", message: M.stale };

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
  if (!draftMatches(ctx, draft, ticket.request)) return { kind: "refused", message: M.invalid };

  let request: ActionRequest;
  if (retry) {
    request = ticket.request;
  } else {
    if (ctx.version !== ticket.version) return { kind: "stale", message: M.stale };
    // The same version, but the group's people or kind may have changed: the request must be the one reviewed.
    const again = reviewAction(ctx, draft, ticket.today);
    if (!again.ok || !sameRequest(again.request, ticket.request)) return { kind: "stale", message: M.stale };
    request = again.request;
  }

  const result = await send(ledger, ctx, ticket, request, retry);
  if (result.kind === "done") {
    revalidatePath("/plans");
    revalidatePath(`/groups/${where.groupId}`, "layout");
  }
  return result;
}

/** What was saved, in a sentence. */
function savedWords(ctx: ActionContext, request: ActionRequest): string {
  const amount = showIn(ctx.currency)(request.body.amountMinor);
  const title = ctx.plan.title.trim() || "the plan";
  switch (request.kind) {
    case "contribute": return `Saved: you added ${amount} to ${title}.`;
    case "pledge": return `Saved: you pledged ${amount} to ${title}.`;
    case "spend": return `Saved: you spent ${amount} from ${title}.`;
    case "pay": return `Saved: you paid ${amount} towards ${title}.`;
  }
}

/** The write for a request, built but not sent, with the ticket's operation ID as its ID. */
function writeOf(plans: ReturnType<typeof planResources>, ticket: ActionTicket, request: ActionRequest): PlanWrite {
  const id = ticket.operationId;
  switch (request.kind) {
    case "contribute": return plans.contribute(ticket.planId, { ...request.body, id });
    case "pledge": return plans.pledge(ticket.planId, { ...request.body, id });
    case "spend": return plans.spend(ticket.planId, { ...request.body, id });
    case "pay": return plans.pay(ticket.planId, { ...request.body, id });
  }
}

/** One write, with the ticket's operation ID as its ID and Idempotency-Key, and what its answer means. */
async function send(ledger: LedgerClient, ctx: ActionContext, ticket: ActionTicket, request: ActionRequest, retry: boolean): Promise<ActionOutcome> {
  const done: ActionOutcome = { kind: "done", message: savedWords(ctx, request) };
  let write: PlanWrite;
  try {
    write = writeOf(planResources(ledger, ticket.groupId, () => ticket.operationId), ticket, request);
  } catch {
    return { kind: "refused", message: M.invalid }; // built from a checked ticket, so never: nothing was sent
  }

  try {
    await write.send();
    return done;
  } catch (e) {
    const x = failureOf(e);
    switch (x.kind) {
      case "conflict":
        if (x.code === "request_in_progress") return { kind: "uncertain", message: M.busy };
        // The plan moved on: someone else's change, or this very one landed after an answer that never came.
        return retry ? landed(ledger, ticket, done) : { kind: "stale", message: M.stale };
      case "forbidden":
      case "not-found":
        return { kind: "gone", message: M.gone };
      case "http":
        // Only the ledger checking it and refusing it is definite. A 2xx without a body, the server failing, a 401, 408 or
        // 429 may have committed or wasn't looked at: none of those lets go of it.
        if (x.status === 400 || x.status === 422) return { kind: "refused", message: M.refused };
        return { kind: "uncertain", message: M.uncertain };
      default:
        return { kind: "uncertain", message: M.uncertain };
    }
  }
}

/**
 * A retry's conflict may be this very action having landed earlier: the ledger keeps each operation's ID as its entry's,
 * so the plan is read back and looked through for it before calling it anything else.
 */
async function landed(ledger: LedgerClient, ticket: ActionTicket, done: ActionOutcome): Promise<ActionOutcome> {
  const read = await readDetail(ledger, ticket.groupId, ticket.planId);
  if (!read.ok) return read.reason === "gone" ? { kind: "gone", message: M.gone } : { kind: "uncertain", message: M.uncertain };
  const activity = Array.isArray(read.detail?.activity) ? read.detail.activity : [];
  return activity.some((e) => typeof e?.id === "string" && e.id.toLowerCase() === ticket.operationId) ? done : { kind: "stale", message: M.stale };
}
