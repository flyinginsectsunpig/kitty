import type { LedgerClient } from "@kitty/api-client";
import { planResources, PlanRequestError, type ActivityIcon, type ActivityLine, type PlanResource, type PlanResourceDetail } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import { randomUUID } from "expo-crypto";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Loaded } from "../hooks/useLoad";
import { useLedger } from "../ledger";
import { useOffline } from "../offline/OfflineProvider";
import { entryProof } from "../plans/PlanEvidence";
import { dayText } from "../plans/planActions";

/**
 * A group's plan history for Activity's Plans filter, read from the typed plan routes: the group's plans (GET /plans,
 * closed ones included while the ledger still lists them), then each one's own history (GET /plans/{planId}). Nothing is
 * written and nothing is made up: a line is an entry the ledger keeps, with the plan it belongs to. Plans never reach the
 * group's activity feed, so the two filters can't show the same thing twice. A payment the caller made or was paid says
 * so, for its private proof (PlanEvidence).
 */

type PlanEvent = PlanResourceDetail["activity"][number];
type Part = ActivityLine["parts"][number];
export type HistoryPeople = { members: readonly { id: string; displayName: string }[] };

/** `proof`: the caller may see and attach this entry's private proof (entryProof). */
export type PlanHistoryEntry = { id: string; planId: string; date: string; line: ActivityLine; proof: boolean };
/** Which plan a targeted history is of: its title, and what tells it from a namesake (kind, period, closed). */
export type PlanScope = { planId: string; title: string; detail: string };
/**
 * Newest day first; `missing` plans whose history couldn't be read this time. `groupId` and `user` are whose it was read
 * for, so nothing in it is acted on for another group or account. `plan` is the one plan it was asked for (null: all);
 * for one, `scope` says which it is, and `absent` that the group has no such plan, so there is nothing to show.
 */
export type PlanHistory = {
  groupId: string;
  user: string | null;
  plan: string | null;
  scope: PlanScope | null;
  absent: boolean;
  entries: PlanHistoryEntry[];
  missing: number;
};

export const HISTORY_MESSAGES = {
  failed: "Couldn't load the plans' history. Try again in a moment.",
  partial: (n: number) => `${n === 1 ? "One plan's" : `${n} plans'`} history couldn't be loaded. Pull down to try again.`,
  invalid: "That link doesn't point to a plan, so there's no history to show. Choose what to see instead.",
  absent: "This plan isn't in this group, or it's no longer available, so there's no history to show. Choose what to see instead.",
  none: "No history for this plan yet.",
} as const;

const KIND: Record<string, string> = { bill: "Bill", budget: "Budget", list: "List", pot: "Pot" };
const FULL_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "December 2026" for 2026-12, or null. */
function monthName(month: string): string | null {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  const name = m ? FULL_MONTHS[Number(m[2]) - 1] : undefined;
  return m && name ? `${name} ${m[1]}` : null;
}

/** What a plan is, with the period or due date that tells one month's namesake from another's. */
export function planScope(plan: PlanResource, month: string): PlanScope {
  const due = dayText(plan.dueOn);
  const period =
    plan.kind === "bill" || plan.kind === "pot" ? (due ? `Due ${due}` : null)
    : plan.kind === "budget"
      ? plan.budgetPeriod === "until"
        ? due && dayText(plan.budgetEndsOn) ? `${due} to ${dayText(plan.budgetEndsOn)}` : "Until its end date"
        : monthName(month)
      : null;
  return {
    planId: plan.id,
    title: plan.title.trim() || "Untitled plan",
    detail: [KIND[plan.kind] ?? "Plan", period, plan.closed ? "Closed" : null].filter(Boolean).join(" · "),
  };
}
const STARTED = new Set(["bill", "collection", "budget", "goal", "list"]);

/** One entry of a plan's history as a line: who did what to which plan, and what kind of plan it is. */
export function planHistoryLine(e: PlanEvent, plan: Pick<PlanResource, "title" | "kind" | "closed">, ctx: HistoryPeople & { meId: string; currency: string }): ActivityLine {
  const member = ctx.members.find((m) => m.id === e.actorId);
  const actor = e.actorId === ctx.meId ? "You" : member?.displayName ?? "A former member";
  const whom = e.memberId === ctx.meId ? "you" : ctx.members.find((m) => m.id === e.memberId)?.displayName ?? "a former member";
  let amount: string | null = null;
  if (Number.isSafeInteger(e.amountMinor) && e.amountMinor > 0) {
    try {
      amount = formatMoney(e.amountMinor, ctx.currency);
    } catch {
      amount = null; // a currency the app can't show: the line says what happened without it
    }
  }
  const title: Part = { text: plan.title.trim() || "Untitled plan", strong: true };
  const line = (icon: ActivityIcon, before: string, after = ""): ActivityLine => ({
    parts: [{ text: before }, title, { text: after }].filter((p) => p.text !== ""),
    detail: [KIND[plan.kind] ?? "Plan", plan.closed ? "Closed" : null, e.reversed ? "Reversed" : null, e.note?.trim() || null].filter(Boolean).join(" · "),
    icon,
    who: member?.displayName ?? null,
  });
  const some = (text: string) => (amount ? `${text} ${amount}` : text);

  if (STARTED.has(e.action)) return line("added", `${actor} started `);
  switch (e.action) {
    case "contribute":
    case "deposit": return line("added", `${amount ? some(`${actor} added`) : `${actor} added money`} to `);
    case "pledge": return line("added", `${some(`${actor} pledged`)} to `);
    case "pay": return line("payment", `${some(`${actor} paid`)} for `);
    case "link": return line("link", `${actor} linked ${amount ? `a payment of ${amount}` : "a payment"} to `);
    case "spend": return line("payment", `${amount ? some(`${actor} spent`) : `${actor} spent money`} from `);
    case "withdraw": return line("payment", `${actor} took ${amount ?? "money"} out of `);
    case "refund": return line("payment", `${actor} refunded ${amount ?? "money"} to ${whom} from `);
    case "checkout": return line("payment", `${actor} checked out `, amount ? `, ${amount}` : "");
    case "reverse": return line("changed", `${actor} reversed an entry on `);
    case "claim": return line("changed", `${actor} claimed `);
    case "release": return line("changed", `${actor} released `);
    case "finalise": return line("changed", `${actor} confirmed the total of `, amount ? `: ${amount}` : "");
    case "cancel": return line("deleted", `${actor} closed `);
    case "rename": return line("changed", `${actor} renamed `);
    case "add_item": return line("added", `${actor} added an item to `);
    case "tick_item": return line("changed", `${actor} ticked an item on `);
    case "untick_item": return line("changed", `${actor} unticked an item on `);
    case "reorder_items": return line("changed", `${actor} reordered `);
    case "scheduled": return { ...line("repeat", "", " was added for the month"), who: null };
    default: return line("changed", `${actor} changed `);
  }
}

/** At most this many plans' histories are read at once, so a group with many plans doesn't send them all together. */
export const HISTORY_READS = 4;

/**
 * Reads the group's plans, then each one's history, a few at a time; one that can't be read is counted, not guessed at.
 * Once `current` says the read is no longer wanted, no further history is asked for and the answer is null.
 */
export async function readPlanHistory(
  ledger: LedgerClient,
  groupId: string,
  people: HistoryPeople,
  current: () => boolean = () => true,
  only: string | null = null,
): Promise<Omit<PlanHistory, "user"> | null> {
  const plans = planResources(ledger, groupId, randomUUID);
  // One plan asked for: only its own read, with no list and no other plan's history.
  const ids = only !== null ? [only] : [...new Set((await plans.list()).plans.map((p) => p.id))];
  if (!current()) return null;
  // Each answer keeps its plan's place in the list, whichever comes back first.
  const reads: PromiseSettledResult<PlanResourceDetail>[] = [];
  let next = 0;
  const reader = async () => {
    while (next < ids.length && current()) {
      const i = next++;
      try {
        reads[i] = { status: "fulfilled", value: await plans.get(ids[i]!) };
      } catch (reason) {
        reads[i] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(HISTORY_READS, ids.length) }, () => reader()));
  if (!current()) return null;
  if (only !== null) {
    const r = reads[0]!;
    if (r.status === "rejected") {
      if (r.reason instanceof PlanRequestError && r.reason.kind === "not-found") return { groupId, plan: only, scope: null, absent: true, entries: [], missing: 0 };
      throw r.reason;
    }
    // The ledger answers for this group's plans only; anything else is not the plan that was asked for.
    if (r.value.plan.id !== only) return { groupId, plan: only, scope: null, absent: true, entries: [], missing: 0 };
  }
  const seen = new Set<string>();
  const entries: PlanHistoryEntry[] = [];
  let missing = 0;
  reads.forEach((r) => {
    if (r.status === "rejected") {
      // A plan gone since the list was read has nothing to show; any other failure is said.
      if (!(r.reason instanceof PlanRequestError && r.reason.kind === "not-found")) missing++;
      return;
    }
    const detail = r.value;
    const ctx = { ...people, meId: detail.meId, currency: detail.currency.trim() };
    for (const e of detail.activity ?? []) {
      if (seen.has(e.id) || e.itemId !== detail.plan.id) continue;
      seen.add(e.id);
      entries.push({ id: e.id, planId: detail.plan.id, date: e.date, line: planHistoryLine(e, detail.plan, ctx), proof: entryProof(e, detail.plan.id, detail.meId) });
    }
  });
  // The ledger lists each plan's newest first; across plans, by day (a stable sort keeps each plan's own order).
  entries.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const first = reads[0];
  const target = only !== null && first?.status === "fulfilled" ? first.value : null;
  return { groupId, plan: only, scope: target ? planScope(target.plan, target.month) : null, absent: false, entries, missing };
}

type HistoryState = Omit<Loaded<PlanHistory>, "reload">;
const NO_STATE: HistoryState = { data: null, error: null, notFound: false, loading: false };

/**
 * The history, read each time `wanted` turns true and again on `reload`; only the newest read lands. With `plan`, only
 * that plan's own history is read. What was read for another group or plan is never shown for this one.
 */
export function usePlanHistory(groupId: string, people: HistoryPeople, wanted: boolean, plan: string | null = null): Loaded<PlanHistory> {
  const ledger = useLedger();
  const { userKey } = useOffline();
  const key = JSON.stringify([userKey, groupId, plan]);
  const [kept, setState] = useState<HistoryState & { key: string }>({ ...NO_STATE, key });
  const state: HistoryState = wanted && kept.key === key ? kept : { ...NO_STATE, loading: wanted };
  const latest = useRef(0); // a newer read, or none being wanted any more, stops the one before from asking for more
  useEffect(
    () => () => {
      latest.current++;
    },
    [],
  );
  const peopleNow = useRef(people);
  peopleNow.current = people;

  const reload = useCallback(async () => {
    const request = ++latest.current;
    const current = () => request === latest.current;
    const same = (s: HistoryState & { key: string }) => (s.key === key ? s : { ...NO_STATE, key });
    setState((s) => ({ ...same(s), loading: true, error: null }));
    try {
      const data = await readPlanHistory(ledger, groupId, peopleNow.current, current, plan);
      if (data && current()) setState({ key, data: { ...data, user: userKey }, error: null, notFound: false, loading: false });
    } catch (e) {
      if (!current()) return;
      if (e instanceof PlanRequestError && e.kind === "not-found") setState((s) => ({ ...same(s), notFound: true, loading: false }));
      else setState((s) => ({ ...same(s), error: e instanceof PlanRequestError ? e.message : HISTORY_MESSAGES.failed, loading: false }));
    }
  }, [ledger, groupId, userKey, plan, key]);

  // Opening the filter reads it afresh (again after Group activity); closing it, another group or leaving the screen
  // supersedes whatever was still being read.
  useEffect(() => {
    if (!wanted) return;
    void reload();
    return () => {
      latest.current++;
    };
  }, [wanted, reload]);

  return { ...state, reload };
}
