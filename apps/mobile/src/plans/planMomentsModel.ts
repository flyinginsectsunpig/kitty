import type { PlanResource } from "@kitty/core";

/**
 * Phase 6: what Kitty's Plans moments go by, apart from the screens that draw them. Type-only imports and storage passed
 * in, so plain Node can load this file as is.
 *
 * Every moment follows a save the ledger confirmed (planFeed's queue, or a list tick the ledger settled), never a tap, an
 * optimistic copy, a refusal, a stale or a repeated answer. None of them stores or works out money: a budget's mood is read
 * from the ledger's own figures, and the only thing kept on the phone is which pots already had their goal confetti.
 */

const minor = (v: unknown): v is number => Number.isSafeInteger(v);
const filled = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

// Budgets -------------------------------------------------------------------------------------------------------------

/** From this whole percent of a budget spent, Kitty peeks over its tin. */
export const PEEK_PERCENT = 90;

/** Kitty peeking over the tin (90% spent, up to the limit itself), or covering its eyes (past the limit). Calm either way. */
export type BudgetMood = "peek" | "cover";

/**
 * How a budget's Kitty looks, from the ledger's figures (what's left as planFeed reads it): null for anything but a budget
 * with a limit, or one under 90% spent. 90% is whole percent, never rounded up to it; exactly at the limit still peeks.
 */
export function budgetMood(plan: Pick<PlanResource, "kind" | "targetMinor" | "usedMinor" | "remainingMinor">): BudgetMood | null {
  if (plan?.kind !== "budget" || !minor(plan.targetMinor) || plan.targetMinor <= 0) return null;
  const limit = plan.targetMinor;
  const left = minor(plan.remainingMinor) ? plan.remainingMinor : minor(plan.usedMinor) ? limit - plan.usedMinor : null;
  if (left === null) return null;
  if (left < 0) return "cover";
  const spent = limit - left;
  if (spent <= 0) return null;
  const percent = Number((BigInt(spent) * BigInt(100)) / BigInt(limit));
  return percent >= PEEK_PERCENT ? "peek" : null;
}

// Goal confetti -------------------------------------------------------------------------------------------------------

/** ./storage's primitives, as far as the marks need them. */
export type MarkStorage = {
  userPrefix(user: string): string;
  readJson<T>(key: string): Promise<T | null>;
  writeJson(key: string, value: unknown): Promise<void>;
};

/**
 * Which pots already had their goal confetti, per account, kept across restarts: `kitty:<userKey>:plan-moments`, a list of
 * groupId:planId and nothing else. `claim` says yes once per pot, ever, so a retried save's stored answer, a goal crossed
 * again after a refund or a restart never throws it twice. Storage failing says no: none rather than twice.
 */
export function createGoalMarks(deps: { storage: MarkStorage }) {
  if (typeof deps?.storage?.readJson !== "function" || typeof deps.storage.writeJson !== "function" || typeof deps.storage.userPrefix !== "function") {
    throw new TypeError("Goal marks need the phone's storage.");
  }
  const { storage } = deps;
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => {});
    return next;
  };
  const keyOf = (user: string) => `${storage.userPrefix(user)}plan-moments`;

  return {
    /** True the first time `user` claims `pot` (groupId:planId), false ever after, or when it can't be told. */
    claim(user: string, pot: string): Promise<boolean> {
      if (!filled(user) || !filled(pot)) return Promise.resolve(false);
      return serial(async () => {
        try {
          const saved = await storage.readJson<unknown>(keyOf(user));
          const marks = Array.isArray(saved) ? saved.filter(filled) : [];
          if (marks.includes(pot)) return false;
          await storage.writeJson(keyOf(user), [...marks, pot]);
          return true;
        } catch {
          return false;
        }
      });
    },
  };
}

export type GoalMarks = ReturnType<typeof createGoalMarks>;

// List ticks ----------------------------------------------------------------------------------------------------------

/** A tick the ledger applied for `user`, as the replay settled it: its operation ID, and the state it set. */
export type TickConfirmed = { user: string; groupId: string; planId: string; itemId: string; operationId: string; ticked: boolean };

/**
 * Kitty's paw strike on a ticked item, only once the ledger applied the tick. Heard only by whoever listens now (the list
 * open on screen): nothing waits for later, so a tick confirmed while its list was closed never strikes on opening it.
 * Each operation strikes at most once, however often its answer is reported; an untick is never struck.
 */
export function createTickMoments(remember = 500) {
  const seen = new Set<string>();
  const listeners = new Set<(tick: TickConfirmed) => void>();
  return {
    /** Reports a confirmed tick: true when it strikes (ticked, and not reported before). */
    confirm(tick: TickConfirmed): boolean {
      const t = tick as Partial<TickConfirmed> | null;
      if (typeof t !== "object" || t === null || ![t.user, t.groupId, t.planId, t.itemId, t.operationId].every(filled) || t.ticked !== true) return false;
      const once = `${t.user}\n${t.operationId}`;
      if (seen.has(once)) return false;
      seen.add(once);
      if (seen.size > remember) seen.delete(seen.values().next().value!);
      listeners.forEach((l) => l(tick));
      return true;
    },
    subscribe(listener: (tick: TickConfirmed) => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export type TickMoments = ReturnType<typeof createTickMoments>;

// Timing --------------------------------------------------------------------------------------------------------------

export type MomentKind = "strike" | "crumple" | "confetti";

/**
 * How long a list or checkout moment plays, in milliseconds. With animations removed nothing moves: a paw strike and
 * confetti have no still picture (the tick and the goal already show), and the slip in the pencil cat's paws holds a moment.
 */
export function momentTiming(kind: MomentKind, reduceMotion: boolean) {
  if (reduceMotion) return { animate: false, draw: 0, total: kind === "crumple" ? 1200 : 0 };
  switch (kind) {
    case "strike":
      return { animate: true, draw: 420, total: 700 };
    case "crumple":
      return { animate: true, draw: 900, total: 1500 };
    case "confetti":
      return { animate: true, draw: 900, total: 900 };
  }
}

export type MomentTiming = ReturnType<typeof momentTiming>;
