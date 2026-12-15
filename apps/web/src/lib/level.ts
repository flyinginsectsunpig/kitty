import { inBox, type ExpenseFormState } from "@kitty/core";
import { parseMoney, previewSplit } from "@kitty/money";

export type Share = { memberId: string; minor: number };

/** The shares someone typed stay; the rest of the total is split equally over the others (the same cents as the equal split). */
export function levelShares(totalMinor: number, included: string[], typed: Record<string, number>): Share[] {
  const kept = (id: string) => included.includes(id) && typed[id] !== undefined;
  const rest = included.filter((id) => !kept(id));
  const room = totalMinor - included.filter(kept).reduce((sum, id) => sum + typed[id]!, 0);
  const level = new Map<string, number>();
  if (rest.length > 0 && room > 0) {
    const split = previewSplit(room, "equal", rest.map((memberId) => ({ memberId, value: null })));
    if (Array.isArray(split)) for (const s of split) level.set(s.memberId, s.minor);
  }
  return included.map((memberId) => ({ memberId, minor: kept(memberId) ? typed[memberId]! : (level.get(memberId) ?? 0) }));
}

/** 0 when it adds up, more than 0 still to split, less than 0 too much. */
export function leftOver(totalMinor: number, shares: Share[]): number {
  return totalMinor - shares.reduce((sum, s) => sum + s.minor, 0);
}

/** The form's state for the ledger: nothing typed is "equal", something typed is "exact". Percent and shares are left alone. */
export function withShares(state: ExpenseFormState, typed: Record<string, number>): ExpenseFormState {
  if (state.method === "percent" || state.method === "shares") return state;
  const included = state.participants.filter((p) => p.included).map((p) => p.memberId);
  if (!included.some((id) => typed[id] !== undefined)) {
    return { ...state, method: "equal", participants: state.participants.map((p) => ({ ...p, value: "" })) };
  }
  const shares = levelShares(parseMoney(state.amount, state.currency) ?? 0, included, typed);
  return {
    ...state,
    method: "exact",
    participants: state.participants.map((p) => ({ ...p, value: p.included ? inBox(shares.find((s) => s.memberId === p.memberId)!.minor, state.currency) : "" })),
  };
}

/** Typed shares in another currency: kept when each is still a valid amount there (same digits), otherwise all dropped. */
export function keepTyped(typed: Record<string, number>, from: string, to: string): Record<string, number> {
  const kept: Record<string, number> = {};
  for (const [id, minor] of Object.entries(typed)) {
    const again = parseMoney(inBox(minor, from), to);
    if (again === null) return {};
    kept[id] = again;
  }
  return kept;
}

/** The even split as percent text for the people in, adding up to 100 ("33,34", "33,33", "33,33"). */
export function evenPercent(ids: string[]): Record<string, string> {
  const split = previewSplit(10_000, "equal", ids.map((memberId) => ({ memberId, value: null })));
  return Object.fromEntries((Array.isArray(split) ? split : []).map((s) => [s.memberId, inBox(s.minor, "ZAR")])); // two decimals
}
