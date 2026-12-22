import type { LedgerClient } from "@kitty/api-client";
import { planResources, PlanRequestError, type ActivityIcon, type ActivityLine, type PlanResource, type PlanResourceDetail } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import { randomUUID } from "expo-crypto";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Loaded } from "../hooks/useLoad";
import { useLedger } from "../ledger";
import { useOffline } from "../offline/OfflineProvider";
import { entryProof } from "../plans/PlanEvidence";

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
/**
 * Newest day first; `missing` plans whose history couldn't be read this time. `groupId` and `user` are whose it was read
 * for, so nothing in it is acted on for another group or account.
 */
export type PlanHistory = { groupId: string; user: string | null; entries: PlanHistoryEntry[]; missing: number };

export const HISTORY_MESSAGES = {
  failed: "Couldn't load the plans' history. Try again in a moment.",
  partial: (n: number) => `${n === 1 ? "One plan's" : `${n} plans'`} history couldn't be loaded. Pull down to try again.`,
} as const;

const KIND: Record<string, string> = { bill: "Bill", budget: "Budget", list: "List", pot: "Pot" };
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
export async function readPlanHistory(ledger: LedgerClient, groupId: string, people: HistoryPeople, current: () => boolean = () => true): Promise<Omit<PlanHistory, "user"> | null> {
  const plans = planResources(ledger, groupId, randomUUID);
  const board = await plans.list();
  if (!current()) return null;
  const ids = [...new Set(board.plans.map((p) => p.id))];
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
  return { groupId, entries, missing };
}

/** The history, read each time `wanted` turns true and again on `reload`; only the newest read lands. */
export function usePlanHistory(groupId: string, people: HistoryPeople, wanted: boolean): Loaded<PlanHistory> {
  const ledger = useLedger();
  const { userKey } = useOffline();
  const [state, setState] = useState<Omit<Loaded<PlanHistory>, "reload">>({ data: null, error: null, notFound: false, loading: false });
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
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await readPlanHistory(ledger, groupId, peopleNow.current, current);
      if (data && current()) setState({ data: { ...data, user: userKey }, error: null, notFound: false, loading: false });
    } catch (e) {
      if (!current()) return;
      if (e instanceof PlanRequestError && e.kind === "not-found") setState((s) => ({ ...s, notFound: true, loading: false }));
      else setState((s) => ({ ...s, error: e instanceof PlanRequestError ? e.message : HISTORY_MESSAGES.failed, loading: false }));
    }
  }, [ledger, groupId, userKey]);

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
