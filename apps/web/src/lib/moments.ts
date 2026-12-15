import type { StandingKind } from "@kitty/core";

/** What happened, for the cat to act out. */
export type Moment =
  | { kind: "expense"; payerId: string; shares: { memberId: string; minor: number }[]; currency: string }
  | { kind: "payment"; fromId: string; toId: string; minor: number; currency: string }
  | { kind: "reminder"; memberId: string };

/** What a save leaves for the group's page: the moment to play, if any, and the words for the message. */
export type Note = { moment: Moment | null; message: string };

type Listener = () => void;
const waiting = new Map<string, Note>();
const listeners = new Set<Listener>();

/** Notes wait here, so one left before the group's page is open is there when it opens. A note is given once. */
export const notes = {
  leave(groupId: string, note: Note) {
    waiting.set(groupId, note);
    listeners.forEach((fn) => fn());
  },
  take(groupId: string): Note | null {
    const note = waiting.get(groupId) ?? null;
    waiting.delete(groupId);
    return note;
  },
  subscribe(fn: Listener): () => void {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  },
};

export type Step = "box" | "coin-in" | "deal" | "slip" | "stamp" | "coin-across" | "slips-back" | "sleep" | "bell";

/** In order, what to play. `before` and `after` are where you stood: the cat leaves its box for a first expense, and sleeps after the last payment. */
export function steps(m: Moment, before: StandingKind, after: StandingKind): Step[] {
  if (m.kind === "reminder") return ["bell"];
  if (m.kind === "expense") return [...(before === "nothing" ? (["box"] as const) : []), "coin-in", "deal"];
  return ["slip", "stamp", "coin-across", ...(after === "allSquare" ? (["slips-back", "sleep"] as const) : [])];
}
