"use server";

import { randomUUID } from "node:crypto";
import type { LedgerClient } from "@kitty/api-client";
import { planResources, startGroup, type PlanResourceDetail } from "@kitty/core";
import { revalidatePath } from "next/cache";
import { getLedger } from "@/lib/ledger";
import { localDay, planHref } from "@/lib/plan-feed";
import {
  checkForm, daysBetween, MESSAGES, NEW_GROUP, parseForm, parseTicket, readStartGroups, reviewOf, type ReviewResult, type StartedPlan, type StartFrom,
  type StartResult, type StartSpec, type StartTicket,
} from "@/lib/start-plan";

/**
 * Start a plan's two steps, on the server, where the ledger's token stays. Both take only what the page sends, check it
 * again as the ledger would, and answer in Kitty's words, never the ledger's. Nothing is retried on its own.
 */

type Failure = { kind?: unknown; code?: unknown; status?: unknown };
const failureOf = (e: unknown): Failure => (typeof e === "object" && e !== null ? (e as Failure) : {});

/**
 * Checks the form and makes its summary. An existing group's board is read just now: the summary is confirmed against its
 * version and currency. The IDs the plan (and a new group) will have are made here, once, and kept by the page with it.
 */
export async function reviewStart(raw: unknown): Promise<ReviewResult> {
  const form = parseForm((raw as { form?: unknown } | null)?.form);
  if (!form) return { ok: false, message: MESSAGES.invalid };
  const today = localDay(new Date());

  if (form.group === NEW_GROUP) {
    const checked = checkForm(form, { groups: [], today });
    if (!checked.ok) return { ok: false, errors: checked.errors };
    const s = checked.spec;
    return { ok: true, review: reviewOf(s, { planId: randomUUID(), groupId: randomUUID(), version: null, currency: s.currency, today }) };
  }

  const ledger = await getLedger();
  const groups = await readStartGroups(ledger);
  if (!groups.ok) return { ok: false, message: groups.error };
  const checked = checkForm(form, { groups: groups.groups, today });
  if (!checked.ok) return { ok: false, errors: checked.errors };
  const s = checked.spec;

  let board;
  try {
    board = await planResources(ledger, s.groupId!, randomUUID).list();
  } catch (e) {
    const kind = failureOf(e).kind;
    if (kind === "forbidden" || kind === "not-found") return { ok: false, gone: true, errors: { group: MESSAGES.gone } };
    return { ok: false, message: kind === "network" ? MESSAGES.offline : MESSAGES.checkFailed };
  }
  if (!Number.isSafeInteger(board?.version) || board.version < 0) return { ok: false, message: MESSAGES.checkFailed };
  // The amount was read in the group's currency as listed: a board in another one has changed under it.
  if (typeof board.currency !== "string" || board.currency.trim() !== s.currency) return { ok: false, message: MESSAGES.currencyChanged };
  return { ok: true, review: reviewOf(s, { planId: randomUUID(), groupId: s.groupId!, version: board.version, currency: s.currency, today }) };
}

/**
 * Sends a confirmed plan: the form as it was reviewed, its ticket, and how many times this ticket has been sent before. The
 * request is built from the form again, checked again, with the ticket's IDs, version and day, so a retry is the very same
 * request. Once the ledger confirms it, the pages that show it are refreshed and the page is told where to open it.
 */
export async function confirmStart(raw: unknown): Promise<StartResult> {
  const input = raw as { form?: unknown; ticket?: unknown; attempt?: unknown; from?: unknown } | null;
  const form = parseForm(input?.form);
  const ticket = parseTicket(input?.ticket);
  const attempt = input?.attempt;
  const from: StartFrom = input?.from === "group" ? "group" : "plans";
  if (!form || !ticket || !Number.isSafeInteger(attempt) || (attempt as number) < 0) return { kind: "refused", message: MESSAGES.invalid };
  const retry = (attempt as number) > 0;
  const newGroup = form.group === NEW_GROUP;
  // A new group's ticket has no board; an existing group's is for that group.
  if (newGroup !== (ticket.version === null) || (!newGroup && form.group.toLowerCase() !== ticket.groupId)) return { kind: "refused", message: MESSAGES.invalid };
  // Reviewed on another day than today, give or take the time zones: review again, as the month a budget starts may differ.
  // A retry is sent on the day it was reviewed, whenever it is, so it stays the very same request.
  if (!retry && Math.abs(daysBetween(ticket.today, localDay(new Date()))) > 1) return { kind: "stale", message: MESSAGES.stale };

  const ledger = await getLedger();
  let spec: StartSpec;
  if (newGroup) {
    const checked = checkForm(form, { groups: [], today: ticket.today });
    if (!checked.ok) return { kind: "refused", message: MESSAGES.invalid, errors: checked.errors };
    spec = checked.spec;
  } else {
    const groups = await readStartGroups(ledger);
    // Not sent this time; one that went before without an answer still has none.
    if (!groups.ok) return retry ? { kind: "uncertain", message: MESSAGES.uncertain } : { kind: "unsent", message: groups.error };
    const checked = checkForm(form, { groups: groups.groups, today: ticket.today });
    if (!checked.ok) {
      if (checked.errors.group) return { kind: "gone", message: MESSAGES.gone };
      return { kind: "refused", message: MESSAGES.invalid, errors: checked.errors };
    }
    spec = checked.spec;
  }
  if (spec.currency !== ticket.currency) return { kind: "stale", message: MESSAGES.currencyChanged };

  const result = await send(ledger, spec, ticket, retry);
  if (result.kind !== "done") return result;
  const started = startedPlan(spec, ticket, result.detail, from);
  revalidatePath("/plans");
  revalidatePath(`/groups/${ticket.groupId}`, "layout");
  if (newGroup) revalidatePath("/groups");
  return { kind: "done", started };
}

type Sent = { kind: "done"; detail: PlanResourceDetail | null } | Exclude<StartResult, { kind: "done" }>;

/** One request, with the ticket's IDs as its Idempotency-Key, and what its answer means. */
async function send(ledger: LedgerClient, spec: StartSpec, ticket: StartTicket, retry: boolean): Promise<Sent> {
  const reuse = () => ticket.planId;
  let request: () => Promise<PlanResourceDetail>;
  try {
    if (spec.groupId !== null) {
      const write = planResources(ledger, ticket.groupId, reuse).create({ ...spec.plan, id: ticket.planId, version: ticket.version! });
      request = () => write.send();
    } else {
      const start = startGroup(ledger, reuse, {
        group: { id: ticket.groupId, name: spec.groupName, baseCurrency: spec.currency, kind: spec.groupKind },
        plan: { ...spec.plan, id: ticket.planId },
      });
      request = () => start.send().then((s) => s.plan);
    }
  } catch {
    return { kind: "refused", message: MESSAGES.invalid }; // built from a checked form, so never: nothing was sent
  }

  try {
    return { kind: "done", detail: await request() };
  } catch (e) {
    const x = failureOf(e);
    switch (x.kind) {
      case "conflict":
        if (x.code === "request_in_progress") return { kind: "uncertain", message: MESSAGES.busy };
        // The group's IDs already used: this very start, landed before, or not this one at all.
        if (spec.groupId === null) return landed(ledger, ticket, { kind: "refused", message: MESSAGES.refused });
        // The board moved on: someone else's change, or this one landed after an answer that never came.
        return retry ? landed(ledger, ticket, { kind: "stale", message: MESSAGES.stale }) : { kind: "stale", message: MESSAGES.stale };
      case "forbidden":
      case "not-found":
        return { kind: "gone", message: MESSAGES.gone };
      case "refused":
        return { kind: "refused", message: MESSAGES.refused };
      case "http":
        // Only the ledger checking it and refusing it is definite. A 2xx without a body, the server failing, a 401, 408 or
        // 429 may have committed or wasn't looked at: none of those lets go of it.
        if (x.status === 400 || x.status === 422) return { kind: "refused", message: MESSAGES.refused };
        return { kind: "uncertain", message: MESSAGES.uncertain };
      default:
        return { kind: "uncertain", message: MESSAGES.uncertain };
    }
  }
}

/** A conflict that may be this very request having landed earlier: read it back before calling it anything else. */
async function landed(ledger: LedgerClient, ticket: StartTicket, otherwise: Sent): Promise<Sent> {
  try {
    return { kind: "done", detail: await planResources(ledger, ticket.groupId, randomUUID).get(ticket.planId) };
  } catch (e) {
    const kind = failureOf(e).kind;
    return kind === "not-found" || kind === "forbidden" ? otherwise : { kind: "uncertain", message: MESSAGES.uncertain };
  }
}

/** Where the new plan opens: an existing group's on the page it was started from; a new group's in that group, with People. */
function startedPlan(spec: StartSpec, ticket: StartTicket, detail: PlanResourceDetail | null, from: StartFrom): StartedPlan {
  const { groupId, planId } = ticket;
  const href = spec.newGroup ? `${planHref.group(groupId, planId)}&fresh=1` : from === "plans" ? planHref.all(planId) : planHref.group(groupId, planId);
  const title = typeof detail?.plan?.title === "string" && detail.plan.title.trim() !== "" ? detail.plan.title.trim() : spec.title;
  return { groupId, planId, kind: spec.kind, title, groupName: spec.groupName, groupKind: spec.groupKind, newGroup: spec.newGroup, href };
}
