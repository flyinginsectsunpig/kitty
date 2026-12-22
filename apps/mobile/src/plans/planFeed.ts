import type { MyPlan, PlanResource } from "@kitty/core";

/**
 * Phase 5: the Plans tab and Home's Next up, from /me/plans. Type-only imports and everything else passed in, so plain
 * Node can load this file as is.
 *
 * The ledger decides which plans need the caller and in what order: Needs you first, then by due date. Nothing here
 * re-sorts them or works that out again; it only splits them into Needs you and On track, in the order they came. Each
 * plan is in its own group's currency: amounts are never converted or added up across plans.
 */

/** @kitty/money's formatMoney, passed in. It may throw for a currency it doesn't know. */
export type FeedMoney = { format(minor: number, currency: string): string };

/** Where a row leads: a list opens on the Plans tab, any other plan in its details. */
export type PlanTarget = { groupId: string; planId: string; kind: string };

export type FeedRow = PlanTarget & {
  /** groupId:planId, unique on the feed. */
  key: string;
  title: string;
  groupName: string;
  needsYou: boolean;
  /** Under the title: the group, or how far a pot has got. */
  subtitle: string;
  /** The figure on the right, in the plan's own currency, or a list's items; null when there's nothing to show. */
  amount: string | null;
  /** Under the figure: what it means. */
  note: string | null;
  /** A pot with a goal: how much of it is in, 0 to 1 for the bar, and the whole percent read out. */
  progress: { fraction: number; percent: number } | null;
  /** Everything above, read out as one. */
  label: string;
};

export type Feed = { needsYou: FeedRow[]; onTrack: FeedRow[] };

export const FEED_MESSAGES = {
  offline: "Couldn't reach Kitty. Check your connection, then try again.",
  failed: "Couldn't load your plans. Try again in a moment.",
  empty: "No plans yet. Start one for a bill, a trip, a shared shop or a monthly budget.",
  missing: "That plan isn't in your plans any more.",
} as const;

/** Where the feed is kept on the phone, under the signed-in account. */
export const PLANS_CACHE = "me-plans";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_MS = 86_400_000;

const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const minor = (v: unknown): v is number => Number.isSafeInteger(v);

/** A plan the feed can show: anything else, from the ledger or an old copy on the phone, is left out. */
export function isMyPlan(v: unknown): v is MyPlan {
  const p = v as MyPlan | null;
  if (typeof p !== "object" || p === null || !text(p.groupId) || typeof p.groupName !== "string" || !text(p.currency)) return false;
  if (typeof p.needsYou !== "boolean" || typeof p.plan !== "object" || p.plan === null) return false;
  const r = p.plan;
  return text(r.id) && text(r.kind) && typeof r.title === "string" && minor(r.usedMinor);
}

/** The plans worth showing, in the order given, each once. */
export function cleanPlans(v: unknown): MyPlan[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  return v.filter((p): p is MyPlan => {
    if (!isMyPlan(p)) return false;
    const key = keyOf(p.groupId, p.plan.id);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export const keyOf = (groupId: string, planId: string) => `${groupId}:${planId}`;

/** An amount in `currency`, or null when it isn't a whole number of minor units or the currency can't be shown. */
export function moneyText(amount: number | null | undefined, currency: string, money: FeedMoney): string | null {
  if (!minor(amount)) return null;
  try {
    return money.format(amount, currency);
  } catch {
    return null;
  }
}

/** Whole percent of `target` that `used` is: 100 only once it's all there, never rounded up to it. */
export function percentOf(used: number, target: number): number {
  if (!minor(used) || !minor(target) || target <= 0 || used <= 0) return 0;
  if (used >= target) return 100;
  return Number((BigInt(used) * BigInt(100)) / BigInt(target));
}

/**
 * How far a pot with a goal has got, and what's in it now, from the ledger's own figures (PlanningEndpoints.Amounts): in
 * a pot one holder keeps, what's to go is the goal less what was put in net of refunds, and the holder spending from it
 * lowers only what's held; in a pot each person keeps, what counts is what's held. `funded` is what counts towards the
 * goal, `held` the money in the pot now. Figures that can't be the ledger's (to go missing, or less put in than is held)
 * count only what's held, never more. Null for anything but a pot with a goal.
 */
export type PotProgress = { target: number; funded: number; held: number; fraction: number; percent: number };

export function potProgress(plan: Pick<PlanResource, "kind" | "targetMinor" | "usedMinor" | "remainingMinor" | "custody">): PotProgress | null {
  if (plan.kind !== "pot" || !minor(plan.targetMinor) || plan.targetMinor <= 0) return null;
  const target = plan.targetMinor;
  const held = minor(plan.usedMinor) ? Math.max(0, plan.usedMinor) : 0;
  const net = plan.custody === "holder" && minor(plan.remainingMinor) ? target - plan.remainingMinor : null;
  const funded = net !== null && minor(net) && net >= held ? net : held;
  return { target, funded, held, fraction: Math.min(1, Math.max(0, funded / target)), percent: percentOf(funded, target) };
}

function dayNumber(date: string | null | undefined): number | null {
  const m = typeof date === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null;
  if (!m) return null;
  const at = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(at) ? null : at / DAY_MS;
}

/** "24 Dec", with the year when it isn't `today`'s. */
function dayMonth(date: string, today: string): string | null {
  const day = dayNumber(date);
  if (day === null) return null;
  const d = new Date(day * DAY_MS);
  const year = d.getUTCFullYear() === Number(today.slice(0, 4)) ? "" : ` ${d.getUTCFullYear()}`;
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${year}`;
}

/** When something is due, from `today` (YYYY-MM-DD): overdue, today, tomorrow, a weekday within the week, or a date. */
export function dueText(dueOn: string | null, today: string): string | null {
  const due = dayNumber(dueOn);
  const now = dayNumber(today);
  if (due === null || now === null) return null;
  const days = due - now;
  if (days < 0) return "overdue";
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days < 7) return DAYS[new Date(due * DAY_MS).getUTCDay()]!;
  return dayMonth(dueOn!, today);
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const items = (n: number) => (n === 1 ? "1 item" : `${n} items`);

type Shown = Pick<FeedRow, "subtitle" | "amount" | "note" | "progress">;

function bill(p: MyPlan, plan: PlanResource, money: FeedMoney, today: string): Shown {
  const left = plan.remainingMinor ?? plan.targetMinor;
  const paid = !plan.estimated && minor(plan.remainingMinor) && plan.remainingMinor <= 0;
  const due = dueText(plan.dueOn, today);
  const when = paid ? "Paid" : due === null ? null : due === "overdue" ? "Overdue" : plan.claimedBy !== null ? capital(due) : `Due ${due}`;
  const note = [plan.claimedBy !== null && !paid ? "Claimed" : null, plan.estimated ? "Estimate" : null, when].filter(Boolean).join(" · ");
  const amount = moneyText(paid ? plan.targetMinor : left, p.currency, money);
  return { subtitle: p.groupName, amount, note: note || null, progress: null };
}

function pot(p: MyPlan, plan: PlanResource, money: FeedMoney): Shown {
  const used = moneyText(plan.usedMinor, p.currency, money);
  const goal = potProgress(plan);
  const asking = minor(plan.askLeftMinor) && plan.askLeftMinor > 0;
  const ask = asking ? moneyText(plan.askLeftMinor, p.currency, money) : null;
  if (goal === null) {
    const subtitle = p.groupName;
    if (asking) return { subtitle, amount: ask, note: "Your part left", progress: null };
    return { subtitle, amount: used, note: "In the pot", progress: null };
  }
  // How far it's got towards the goal, and, when the holder spent some of it, what's held now apart from that.
  const funded = moneyText(goal.funded, p.currency, money);
  const target = moneyText(goal.target, p.currency, money);
  const held = moneyText(goal.held, p.currency, money);
  const subtitle = funded && target ? [`${funded} of ${target}`, goal.held !== goal.funded && held ? `${held} held` : null].filter(Boolean).join(" · ") : p.groupName;
  const progress = { fraction: goal.fraction, percent: goal.percent };
  if (asking) return { subtitle, amount: ask, note: "Your part left", progress };
  const toGo = minor(plan.remainingMinor) ? plan.remainingMinor : goal.target - goal.funded;
  if (toGo > 0) return { subtitle, amount: moneyText(toGo, p.currency, money), note: "To go", progress };
  return { subtitle, amount: funded, note: "Goal reached", progress };
}

function budget(p: MyPlan, plan: PlanResource, money: FeedMoney, today: string): Shown {
  const ends = plan.budgetPeriod === "until" && plan.budgetEndsOn ? dayMonth(plan.budgetEndsOn, today) : null;
  const period = ends !== null ? `Until ${ends}` : plan.budgetPeriod === "monthly" || plan.monthly ? "This month" : null;
  const subtitle = [p.groupName, period].filter(Boolean).join(" · ");
  const limit = moneyText(plan.targetMinor, p.currency, money);
  if (limit === null || !minor(plan.targetMinor)) return { subtitle, amount: moneyText(plan.usedMinor, p.currency, money), note: "Spent", progress: null };
  const left = minor(plan.remainingMinor) ? plan.remainingMinor : plan.targetMinor - plan.usedMinor;
  if (left < 0) return { subtitle, amount: moneyText(-left, p.currency, money), note: `Over ${limit}`, progress: null };
  return { subtitle, amount: moneyText(left, p.currency, money), note: `Left of ${limit}`, progress: null };
}

function list(p: MyPlan, plan: PlanResource): Shown {
  const left = minor(plan.itemsLeft) && plan.itemsLeft >= 0 ? plan.itemsLeft : null;
  return { subtitle: p.groupName, amount: left === null ? null : left === 0 ? "All got" : items(left), note: "Open list", progress: null };
}

/** One plan as a row: what it is, the figure that matters to the caller, and what that figure means. */
export function feedRow(p: MyPlan, deps: { money: FeedMoney; today: string }): FeedRow {
  const plan = p.plan;
  const shown: Shown =
    plan.kind === "bill" ? bill(p, plan, deps.money, deps.today) :
    plan.kind === "pot" ? pot(p, plan, deps.money) :
    plan.kind === "budget" ? budget(p, plan, deps.money, deps.today) :
    plan.kind === "list" ? list(p, plan) :
    { subtitle: p.groupName, amount: null, note: null, progress: null };
  const title = plan.title.trim() || "Untitled plan";
  const funded = shown.progress === null ? null : `${shown.progress.percent}% funded`;
  // The group is said once: on its own, or as the start of the subtitle.
  const where = shown.subtitle.startsWith(p.groupName) ? [shown.subtitle] : [p.groupName, shown.subtitle];
  const label = [title, ...where, funded, shown.amount, shown.note].filter(Boolean).join(", ");
  return { key: keyOf(p.groupId, plan.id), groupId: p.groupId, planId: plan.id, kind: plan.kind, title, groupName: p.groupName, needsYou: p.needsYou, ...shown, label };
}

/** Needs you and On track, each in the ledger's order. `today` is the phone's date, YYYY-MM-DD. */
export function planFeed(plans: readonly MyPlan[], deps: { money: FeedMoney; today: string }): Feed {
  const rows = cleanPlans(plans).map((p) => feedRow(p, deps));
  return { needsYou: rows.filter((r) => r.needsYou), onTrack: rows.filter((r) => !r.needsYou) };
}

/**
 * Home's Next up: what needs the caller, in the ledger's order (Next up shows the first few). The detail is the row's
 * note, else its subtitle unless that's only the group again; empty when there's nothing more to say. `kind` picks its
 * mark (PlanMark), the same as on Plans and the group.
 */
export function nextUpItems(feed: Feed): { id: string; kind: string; groupName: string; title: string; detail: string; amountLabel?: string }[] {
  return feed.needsYou.map((r) => ({
    id: r.key,
    kind: r.kind,
    groupName: r.groupName,
    title: r.title,
    detail: r.note ?? (r.subtitle === r.groupName ? "" : r.subtitle),
    ...(r.amount === null ? {} : { amountLabel: r.amount }),
  }));
}

export function findRow(feed: Feed, groupId: string, planId: string): FeedRow | null {
  const key = keyOf(groupId, planId);
  return feed.needsYou.find((r) => r.key === key) ?? feed.onTrack.find((r) => r.key === key) ?? null;
}

/** The phone's date as the ledger writes dates. */
export function localDay(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** The plans with `plan` as the ledger confirmed it in reply to a save; whether it needs the caller stays the ledger's call. */
export function withConfirmed(plans: readonly MyPlan[], groupId: string, plan: PlanResource): MyPlan[] {
  return plans.map((p) => (p.groupId === groupId && p.plan.id === plan.id ? { ...p, plan } : p));
}

// Loading ------------------------------------------------------------------------------------------------------------

/** The phone's copy of one account's feed (offline/cache.ts, bound to that account). */
export type FeedStore = {
  read(): Promise<{ data: unknown; savedAt: number } | null>;
  write(plans: MyPlan[]): Promise<void>;
};

export type FeedOutcome =
  /** From the ledger, now. */
  | { kind: "fresh"; plans: MyPlan[] }
  /** The ledger couldn't be read: the phone's last copy, saved at `savedAt`; `error` unless it was just no connection. */
  | { kind: "cached"; plans: MyPlan[]; savedAt: number; error: string | null }
  /** Nothing to show: why. */
  | { kind: "failed"; error: string; offline: boolean };

const offline = (e: unknown) => typeof e === "object" && e !== null && (e as { kind?: unknown }).kind === "network";

/**
 * Loads one account's feed: `fetch` is myPlans over the ledger, `store` this account's copy on the phone. Only the newest
 * load answers; one overtaken by a newer load, or answering after `close` (the account or screen is gone), answers null
 * and saves nothing, so a late reply never shows or lands under another account.
 */
export function createFeedLoader(deps: { fetch(): Promise<MyPlan[]>; store: FeedStore; warn?(message: string, e: unknown): void }) {
  if (typeof deps?.fetch !== "function" || typeof deps.store?.read !== "function" || typeof deps.store.write !== "function") {
    throw new TypeError("The plans feed needs a way to read the ledger and the phone's copy.");
  }
  let latest = 0;
  let closed = false;
  return {
    async load(): Promise<FeedOutcome | null> {
      const request = ++latest;
      const current = () => !closed && request === latest;
      try {
        const plans = cleanPlans(await deps.fetch());
        if (!current()) return null;
        await deps.store.write(plans).catch((e) => deps.warn?.("plans: couldn't save the copy", e));
        return current() ? { kind: "fresh", plans } : null;
      } catch (e) {
        if (!current()) return null;
        const away = offline(e);
        const copy = await deps.store.read().catch(() => null);
        if (!current()) return null;
        if (copy && Array.isArray(copy.data) && typeof copy.savedAt === "number") {
          return { kind: "cached", plans: cleanPlans(copy.data), savedAt: copy.savedAt, error: away ? null : FEED_MESSAGES.failed };
        }
        return { kind: "failed", error: away ? FEED_MESSAGES.offline : FEED_MESSAGES.failed, offline: away };
      }
    },
    /** No more answers: anything still out is dropped. */
    close() {
      closed = true;
    },
  };
}

// Reactions ----------------------------------------------------------------------------------------------------------

/**
 * A save the ledger confirmed, as the screen that made it reports it: the plan from the ledger's reply to that write,
 * and the write's operation ID. Only these start a reaction; reading the feed again never does.
 */
export type SaveSignal =
  | { action: "contribution"; user: string; groupId: string; operationId: string; currency: string; amountMinor: number; plan: PlanResource }
  | { action: "payment"; user: string; groupId: string; operationId: string; plan: PlanResource }
  | { action: "list-add"; user: string; groupId: string; operationId: string; plan: PlanResource };

type ReactionBase = { id: string; user: string; groupId: string; planId: string; key: string; plan: PlanResource; announcement: string };

export type Reaction =
  /** Kitty's pencil draws only the new part of a pot's bar, `from` to `to` (0 to 1); `celebrate` when it reached its goal. */
  | (ReactionBase & { kind: "pencil"; from: number; to: number; celebrate: boolean })
  /** A bill paid in full: a PAID stamp on its bell. */
  | (ReactionBase & { kind: "check" })
  /** Part of a bill paid (or a payment on an estimate): its bell rings once, and a torn stub shows. */
  | (ReactionBase & { kind: "ring" })
  /** Something added to a list: Kitty scribbles on its row, then goes back to the header. */
  | (ReactionBase & { kind: "scribble" });

/** The reaction a confirmed save earns, or null: a save that changes nothing drawn, or isn't one, gets none. */
export function reactionFor(signal: SaveSignal, money: FeedMoney): Reaction | null {
  // Checked field by field: a signal is only trusted as far as it holds up.
  const s = signal as { [K in "action" | "user" | "groupId" | "operationId" | "currency" | "amountMinor"]?: unknown } & { plan?: Partial<PlanResource> | null } | null;
  if (typeof s !== "object" || s === null || !text(s.user) || !text(s.groupId) || !text(s.operationId)) return null;
  const plan = s.plan;
  if (typeof plan !== "object" || plan === null || !text(plan.id) || !minor(plan.usedMinor)) return null;
  const title = (typeof plan.title === "string" && plan.title.trim()) || "The plan";
  const base = { id: s.operationId, user: s.user, groupId: s.groupId, planId: plan.id, key: keyOf(s.groupId, plan.id), plan: plan as PlanResource };
  switch (s.action) {
    case "contribution": {
      const added = s.amountMinor;
      // How far it got as the ledger counts it towards the goal (potProgress), never what's held after spending.
      const goal = plan.kind === "pot" ? potProgress(plan as PlanResource) : null;
      if (goal === null || !minor(added) || added <= 0 || !text(s.currency)) return null;
      const { target, funded } = goal;
      const before = Math.max(0, funded - added);
      const from = Math.min(1, before / target);
      const to = goal.fraction;
      if (to <= from) return null; // already full: nothing new to draw
      const celebrate = before < target && funded >= target;
      const amount = moneyText(added, s.currency, money);
      if (amount === null) return null;
      const said = celebrate ? `${title} reached its goal.` : `${title} is ${goal.percent}% funded.`;
      return { ...base, kind: "pencil", from, to, celebrate, announcement: `${amount} added · ${said}` };
    }
    case "payment":
      if (plan.kind !== "bill") return null;
      // Paid in full only by the ledger's own figure, never on an estimate: anything less is a part payment.
      if (!plan.estimated && minor(plan.remainingMinor) && plan.remainingMinor <= 0) return { ...base, kind: "check", announcement: `${title} is paid.` };
      return { ...base, kind: "ring", announcement: `Payment recorded on ${title}.` };
    case "list-add":
      if (plan.kind !== "list") return null;
      return { ...base, kind: "scribble", announcement: `Added to ${title}.` };
    default:
      return null;
  }
}

/** How long a reaction plays, in milliseconds. With animations removed nothing moves: the end state just shows. */
export function reactionTiming(reaction: Pick<Reaction, "kind"> & { celebrate?: boolean }, reduceMotion: boolean) {
  if (reduceMotion) {
    // A still picture isn't motion: a goal's glasses-off Kitty, a paid bill's stamp and a part payment's stub stay a moment, then go.
    const hold = reaction.kind === "check" || reaction.kind === "ring" || reaction.celebrate ? 1200 : 0;
    return { animate: false, delay: 0, draw: 0, total: hold };
  }
  switch (reaction.kind) {
    case "pencil":
      return { animate: true, delay: 350, draw: 1000, total: reaction.celebrate ? 2400 : 1650 };
    case "check":
      return { animate: true, delay: 0, draw: 450, total: 1200 };
    case "ring":
      return { animate: true, delay: 0, draw: 700, total: 1400 };
    case "scribble":
      return { animate: true, delay: 0, draw: 900, total: 1300 };
  }
}

/**
 * Confirmed saves waiting to be shown, for the signed-in account only. Each operation reacts at most once, however often
 * its reply is reported again (a retry gets the ledger's stored answer), and once taken a reaction is gone: a refresh
 * or reopening the tab never replays it.
 */
export function createPlanReactions(deps: { money: FeedMoney; remember?: number }) {
  if (typeof deps?.money?.format !== "function") throw new TypeError("Plan reactions need a way to show money.");
  const remember = deps.remember ?? 500;
  const seen = new Set<string>();
  let waiting: Reaction[] = [];
  const listeners = new Set<() => void>();
  const tell = () => listeners.forEach((l) => l());

  return {
    /** Reports a confirmed save. Its reaction, queued, or null when it earns none or was reported before. */
    confirm(signal: SaveSignal): Reaction | null {
      const reaction = reactionFor(signal, deps.money);
      if (reaction === null) return null;
      const once = `${reaction.user}\n${reaction.id}`;
      if (seen.has(once)) return null;
      seen.add(once);
      if (seen.size > remember) seen.delete(seen.values().next().value!);
      waiting.push(reaction);
      tell();
      return reaction;
    },
    /** The next reaction for `user`, taken off the queue; anything queued for another account is dropped. */
    take(user: string | null): Reaction | null {
      waiting = waiting.filter((r) => r.user === user);
      return waiting.shift() ?? null;
    },
    /** Whether `user` has a reaction waiting. */
    has(user: string | null): boolean {
      return waiting.some((r) => r.user === user);
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export type PlanReactions = ReturnType<typeof createPlanReactions>;
