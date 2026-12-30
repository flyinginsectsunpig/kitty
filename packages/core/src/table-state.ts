import type { Schemas } from "@kitty/api-client";
import { parseMoney, previewItemized } from "@kitty/money";
import { parsePercentToBasisPoints } from "./expense-form";

export type TableSession = Schemas["TableSessionDto"];

/** How a bill ended for someone who can no longer fetch it (a guest's access ends when it is confirmed or cancelled). */
export type Closed = { how: "confirmed" | "cancelled" | "unknown"; finalKnown: boolean };

export type TableState = {
  session: TableSession;
  /** Highest version a change event has announced; never below the version we hold. */
  wanted: number;
  /** The bill's status at that version, as far as we know. */
  lastStatus: string | null;
  /** Re-fetch regardless of versions: we may have missed events. A read already on its way will do. */
  forced: boolean;
  /** How often the live connection has joined the bill. Each time, only a read started since will do. */
  joins: number;
  /** `joins` when the newest read that was answered started; behind `joins`, a read is still owed. */
  answered: number;
  /** Consecutive re-fetches that failed or came back no newer than what we hold, for backing off. */
  attempt: number;
  /** Re-fetches that ran out of time since the last fresh answer: the next one is given longer. */
  timeouts: number;
  /** The live connection: still opening, joined to the bill, or lost (or never made) and being tried again. */
  link: "opening" | "joined" | "down";
  /** Without a live connection, a re-fetch has been answered anyway: the bill keeps up, only later. */
  polled: boolean;
  /** The last re-fetch failed, and none has been answered since. */
  failing: boolean;
  /** Set once this viewer can no longer read the bill. Terminal. */
  closed: Closed | null;
};

export type TableEvent =
  | { type: "changed"; version: number; status: string }
  /** Events may have been missed (a regular check, the network or the viewer is back): re-fetch, unless one is on its way. */
  | { type: "reconnected" }
  /** The live connection joined the bill, or joined it again: what was read before then may lack a change nobody announced to us. */
  | { type: "joined" }
  /** The live connection was lost, or couldn't be made. It's being tried again. */
  | { type: "interrupted" }
  /** `joins`: the state's when this read started; absent when it isn't a read but the answer to the viewer's own action. */
  | { type: "loaded"; session: TableSession; joins?: number }
  /** The re-fetch says this viewer can no longer see the bill. */
  | { type: "gone" }
  /** The re-fetch itself failed (offline, server error, or `timedOut`: we gave up waiting): try again after a pause. */
  | { type: "failed"; timedOut?: boolean };

export function initialTableState(session: TableSession): TableState {
  return {
    session, wanted: session.version, lastStatus: session.status, forced: false, joins: 0, answered: 0, attempt: 0, timeouts: 0,
    link: "opening", polled: false, failing: false, closed: null,
  };
}

const TERMINAL = new Set(["confirmed", "cancelled"]);

/** True once nothing about the bill can change any more for this viewer: there is nothing left to listen for. */
export function hasEnded(state: TableState): boolean {
  return state.closed !== null || TERMINAL.has(state.session.status);
}

/** True while the screen is behind the server (or might be) and should re-fetch. */
export function needsRefresh(state: TableState): boolean {
  return !hasEnded(state) && (state.forced || state.joins > state.answered || state.wanted > state.session.version);
}

/** What a table screen says about its connection. "polling": there's no live connection, but the regular re-fetches get through. */
export type ConnectionStatus = "live" | "updating" | "polling" | "interrupted";

export const CONNECTION_LABEL: Record<ConnectionStatus, string> = {
  live: "Live",
  updating: "Updating...",
  polling: "Not live - updates may be slow",
  interrupted: "Connection interrupted - retrying",
};

/** A re-fetch that takes no longer than this isn't mentioned: there is one every few seconds. */
export const SLOW_READ_MS = 2_000;

/** `slow`: a re-fetch has been wanted for longer than SLOW_READ_MS. Null once the bill has ended: there's nothing to keep up with. */
export function connectionStatus(state: TableState, slow: boolean): ConnectionStatus | null {
  if (hasEnded(state)) return null;
  const { link, joins, answered, polled, failing } = state;
  if (link === "joined" && joins === answered && !slow) return "live";
  if (link !== "joined" && polled && !(slow && failing)) return "polling";
  return link === "down" || failing ? "interrupted" : "updating";
}

/**
 * Pure state logic behind useTableSession. Versions only move forward: older pushes and late responses are
 * ignored, every announced version is eventually fetched (even when several changes land at once, or one is
 * announced while an older answer is on its way), and joining always re-fetches afresh because events may have
 * been missed.
 */
export function tableReducer(state: TableState, event: TableEvent): TableState {
  if (state.closed) return state;

  switch (event.type) {
    case "changed":
      return event.version > state.wanted ? { ...state, wanted: event.version, lastStatus: event.status } : state;

    case "reconnected":
      return state.forced ? state : { ...state, forced: true };

    case "joined":
      return { ...state, link: "joined", joins: state.joins + 1, attempt: 0 };

    case "interrupted":
      if (state.link === "down") return state;
      return { ...state, link: "down", polled: state.link === "opening" && state.polled }; // what was read while joined says nothing about now

    case "loaded": {
      const held = state.session.version;
      const noProgress = event.session.version < held || (event.session.version === held && held < state.wanted);
      // Still behind: a new attempt is what makes the hook ask again, as nothing else about the state has changed.
      if (noProgress) return needsRefresh(state) ? { ...state, attempt: state.attempt + 1, failing: false } : state;
      const caughtUp = event.session.version >= state.wanted;
      return {
        ...state,
        session: event.session,
        forced: false,
        answered: event.joins ?? state.answered,
        attempt: 0,
        timeouts: event.joins === state.joins ? 0 : state.timeouts, // only a read started since the last join says how slow reads are now
        polled: state.polled || event.joins !== undefined,
        failing: false,
        wanted: caughtUp ? event.session.version : state.wanted,
        lastStatus: caughtUp ? event.session.status : state.lastStatus,
      };
    }

    case "failed":
      return { ...state, attempt: state.attempt + 1, timeouts: event.timedOut ? state.timeouts + 1 : state.timeouts, failing: true };

    case "gone": {
      const how = state.lastStatus === "confirmed" || state.lastStatus === "cancelled" ? state.lastStatus : "unknown";
      // The view we hold is the final split only if the confirmation was the very next change after it.
      const finalKnown = how === "confirmed" && state.wanted === state.session.version + 1;
      return { ...state, forced: false, closed: { how, finalKnown } };
    }
  }
}

/** Reconnect and retry pacing: 1s, 2s, 4s, 8s, then every 15s. It never gives up (phones sleep at the table). */
export function retryDelayMs(previousAttempts: number): number {
  return Math.min(1000 * 2 ** Math.min(previousAttempts, 10), 15_000);
}

/**
 * What the viewer owes, as the table should show it.
 * While the bill is open: only what they tapped, plus the tip on it. Items nobody has tapped are left out and
 * reported as `unclaimedMinor` (the server's preview would hand them all to whoever tapped first).
 * Once it is locked or confirmed: the server's split, which includes each person's part of unclaimed items.
 */
export function myShare(session: TableSession): { minor: number; unclaimedMinor: number; final: boolean } {
  const me = session.viewer.id;
  if (session.status !== "open")
    return { minor: session.preview.find((p) => p.id === me)?.amountMinor ?? 0, unclaimedMinor: 0, final: true };

  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const itemsTotal = sum(session.items.map((i) => i.lineTotalMinor));
  const chargesTotal = sum(session.charges.map((c) => c.amountMinor));
  const claimed = session.items.filter((i) => i.claimants.length > 0);
  const claimedTotal = sum(claimed.map((i) => i.lineTotalMinor));
  const participants = [...new Set(claimed.flatMap((i) => i.claimants.map((c) => c.id)))];
  // Extras (tip, service) follow the claimed items pro rata. If every item is free, the server shares them
  // equally between whoever tapped, so then they all belong to the people who tapped.
  const claimedCharges =
    itemsTotal === 0
      ? participants.length > 0 ? chargesTotal : 0
      : Number((BigInt(chargesTotal) * BigInt(claimedTotal)) / BigInt(itemsTotal));
  const unclaimedMinor = itemsTotal + chargesTotal - claimedTotal - claimedCharges;

  const shares =
    participants.length === 0
      ? []
      : previewItemized(
          claimed.map((i) => ({ itemId: i.id, lineTotalMinor: i.lineTotalMinor, claimerIds: i.claimants.map((c) => c.id) })),
          claimedCharges,
          participants,
        );
  const minor = Array.isArray(shares) ? (shares.find((s) => s.memberId === me)?.minor ?? 0) : 0;
  return { minor, unclaimedMinor, final: false };
}

/** Tip as typed: an amount ("25,50") or a percentage of the items ("10", "12.5"). Floors; null if invalid. */
export function tipToMinor(input: string, mode: "amount" | "percent", itemsTotalMinor: number, currency: string): number | null {
  if (input.trim() === "") return 0;
  if (mode === "amount") return parseMoney(input, currency);
  const bp = parsePercentToBasisPoints(input);
  return bp === null ? null : Number((BigInt(itemsTotalMinor) * BigInt(bp)) / 10_000n);
}
