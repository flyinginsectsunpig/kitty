import type { LedgerClient, Schemas } from "@kitty/api-client";
import type { DetailContext } from "./planActions";

/**
 * Phase 5: confirming an estimated bill's total, from its details. Type-only imports and money passed in, so plain Node
 * can load this file as is.
 *
 * The typed plan routes don't take it, so it goes as the ledger's own PlanCommand "finalise" to POST
 * /groups/{groupId}/planning, against the version and month on screen. PlanWriter takes it on an open estimated bill, for
 * a positive total within the expense limit that covers every payment so far, from the bill's claimant, its creator or the
 * group's coordinator. The details carry no creator, so only the claimant and the household's coordinator as the group
 * read names them are offered it; nothing else is ever taken for authority. Confirming moves no money: nothing is paid or
 * recorded, and nobody owes anything. The bill stops being an estimate, so payments can't go past its total after.
 *
 * On a bill that repeats monthly it confirms that one month's bill alone: each month is its own record, and the ledger keeps
 * the estimate a series' first bill replaces, so later months start from what they did before. Every bill shows in every
 * month's plan, so which month's bill it is comes from its own due date, never the month on screen; one whose details don't
 * say that clearly, on a real date, isn't offered.
 *
 * Each is confirmed first and sent once with its operation ID as the Idempotency-Key; one whose answer never came stays
 * frozen and only ever goes again as it was. It's called saved only once the ledger's own plan shows the total confirmed.
 */

/** @kitty/money, passed in: read what was typed in a currency, and show an amount. */
export type FinaliseMoney = {
  parse(text: string, currency: string): number | null;
  format(minor: number, currency: string): string;
};

export const FINALISE_NAME = "Confirm the total";

/** The ledger's limit on any amount (SplitCalculator.MaxTotalMinor). */
export const MAX_TOTAL = 10_000_000_000;

export const FINALISE_MESSAGES = {
  offline: "Confirming a bill's total needs a connection.",
  closed: "This bill is closed: its total can't be confirmed.",
  unavailable: "That can't be done on this bill.",
  amount: "Enter the bill's total, more than zero.",
  big: "That amount is more than Kitty can keep.",
  monthly: "This bill repeats every month, but its details don't say clearly which month's bill it is, so its total can't be confirmed here. Refresh to check.",
  stale: "The bill changed. Check it and confirm again.",
  uncertain: "Kitty didn't confirm it. It may already be saved: send the very same one again (never saved twice), or refresh to check.",
  busy: "Still saving that. Try again in a moment.",
  unconfirmed: "Kitty answered, but the bill doesn't show that total. Check it below.",
} as const;

const minor = (v: unknown): v is number => Number.isSafeInteger(v);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** The years the ledger takes a date or month in. */
const year = (y: number) => y >= 1900 && y <= 9998;

/** "15 Jan 2028" for a real calendar date YYYY-MM-DD the ledger could hold, or null: never a guess at one that isn't. */
export function dueText(date: unknown): string | null {
  const m = typeof date === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null;
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (!year(y) || mo < 1 || mo > 12 || d < 1 || d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return null;
  return `${d} ${MONTHS[mo - 1]} ${y}`;
}

/** A YYYY-MM month the ledger takes. */
function monthOk(month: unknown): boolean {
  const m = typeof month === "string" ? /^(\d{4})-(\d{2})$/.exec(month) : null;
  return m !== null && year(Number(m[1])) && Number(m[2]) >= 1 && Number(m[2]) <= 12;
}

/**
 * Whether it's clear which bill this is: a one-off is itself; one that repeats is the month's bill its own due date names,
 * a real date, read against a real month on screen (which can be any month: every bill shows in every month's plan).
 */
function identified(ctx: DetailContext): boolean {
  const p = ctx.plan;
  if (p.monthly === false) return true;
  return p.monthly === true && dueText(p.dueOn) !== null && monthOk(ctx.month);
}

/** Whether the caller is the household's coordinator, by the group as last read: never assumed. */
function coordinates(ctx: DetailContext): boolean {
  return ctx.household && typeof ctx.coordinatorId === "string" && ctx.coordinatorId === ctx.meId;
}

/** The ledger's own: the bill's claimant, or the coordinator. */
function entitled(ctx: DetailContext): boolean {
  return (typeof ctx.plan.claimedBy === "string" && ctx.plan.claimedBy === ctx.meId) || coordinates(ctx);
}

/** An open estimated bill, clearly itself, with whole figures: everything but who's asking. */
function estimate(ctx: DetailContext): boolean {
  const p = ctx.plan;
  return p.kind === "bill" && !p.closed && p.estimated === true && identified(ctx) && minor(p.targetMinor) && p.targetMinor > 0 &&
    minor(p.usedMinor) && p.usedMinor >= 0;
}

/** Whether the caller may confirm this bill's total, by the ledger's rules and only what's proven: its claimant or the coordinator. */
export function finaliseFor(ctx: DetailContext): boolean {
  return estimate(ctx) && entitled(ctx);
}

/** A repeating estimate the caller would otherwise be offered, but whose month isn't clear: said why not, rather than left out unexplained. */
export function finaliseWithheld(ctx: DetailContext): boolean {
  const p = ctx.plan;
  return p.kind === "bill" && !p.closed && p.estimated === true && !identified(ctx) && entitled(ctx);
}

/** On the total's form for a monthly bill: which month's bill it is, and that the others stay as they are. Null for a one-off. */
export function finaliseScope(ctx: DetailContext): string | null {
  if (!finaliseFor(ctx) || ctx.plan.monthly !== true) return null;
  return `This is the bill due ${dueText(ctx.plan.dueOn)}. Only its total is confirmed: the other months stay as they are.`;
}

/** Everything the person confirms before anything is sent. */
export type FinaliseReview = {
  planId: string;
  /** The bill's version and month on screen: what it's checked against, and sent with. */
  version: number;
  month: string;
  /** The caller, and who had the bill claimed, as on screen. */
  by: string;
  claimedBy: string | null;
  currency: string;
  /** Which bill: whether it repeats, its own due date as on screen, and that date shown with its year (monthly only, else null). */
  monthly: boolean;
  dueOn: string | null;
  dueText: string | null;
  /** The estimate it replaces, the total confirmed, what's paid so far and what will be left. */
  estimateMinor: number;
  totalMinor: number;
  paidMinor: number;
  leftMinor: number;
  totalText: string;
  /** "Electricity's total is R 1 312,40"; for a monthly bill "The total of Electricity due 15 Jan 2028 is R 1 312,40". */
  heading: string;
  /** Estimate, total, paid and left, as shown; a monthly bill's due date first. */
  figures: string[];
  consequences: string[];
  /** All of it, read out as one. */
  summary: string;
};

/** The review the person confirms for `typed` as the bill's total, or what to fix first. */
export function finaliseReview(ctx: DetailContext, typed: string, money: FinaliseMoney): FinaliseReview | { error: string } {
  const p = ctx.plan;
  if (!finaliseFor(ctx)) {
    return { error: p.kind === "bill" && p.closed ? FINALISE_MESSAGES.closed : finaliseWithheld(ctx) ? FINALISE_MESSAGES.monthly : FINALISE_MESSAGES.unavailable };
  }
  const total = money.parse(typed, ctx.currency);
  if (total === null || !minor(total) || total <= 0) return { error: FINALISE_MESSAGES.amount };
  if (total > MAX_TOTAL) return { error: FINALISE_MESSAGES.big };
  const show = (n: number) => money.format(n, ctx.currency);
  const paid = p.usedMinor;
  if (total < paid) return { error: `${show(paid)} is paid already. Confirm a total of at least that.` };
  const estimateMinor = p.targetMinor!;
  const left = total - paid;
  const title = p.title.trim() || "this bill";
  const totalText = show(total);
  // Offered on a monthly bill only with a real due date: that's the one month it names.
  const due = p.monthly ? dueText(p.dueOn) : null;
  const heading = due === null ? `${title}'s total is ${totalText}` : `The total of ${title} due ${due} is ${totalText}`;
  const figures = [
    ...(due === null ? [] : [`Due: ${due}`]),
    `Estimated: ${show(estimateMinor)}`, `Final total: ${totalText}`, `Paid so far: ${show(paid)}`, `Left to pay: ${show(left)}`,
  ];
  const consequences = [
    left === 0 ? "That's all paid already, so the bill is marked paid." : `${show(left)} will be left to pay.`,
    ...(due === null ? [] : [
      `Only the bill due ${due} changes: the other months of ${title} keep their own figures.`,
      "Later months stay as they are, estimates included: this total isn't carried into them.",
    ]),
    "It stops being an estimate: payments can't go past the total after this.",
    "Nothing is paid or recorded, and nobody owes anything. Payments already recorded stay.",
  ];
  return {
    planId: p.id, version: ctx.version, month: ctx.month, by: ctx.meId, claimedBy: p.claimedBy ?? null, currency: ctx.currency,
    monthly: p.monthly, dueOn: p.dueOn ?? null, dueText: due,
    estimateMinor, totalMinor: total, paidMinor: paid, leftMinor: left, totalText, heading, figures, consequences,
    summary: [`Check before saving: ${heading}.`, ...figures.map((f) => `${f}.`), ...consequences].join(" "),
  };
}

/** A confirmed total goes only against the bill as it's on screen, the same month's bill included: otherwise the person confirms again. */
export function finaliseStale(review: FinaliseReview, ctx: DetailContext): boolean {
  const p = ctx.plan;
  return review.planId !== p.id || review.version !== ctx.version || review.month !== ctx.month || review.by !== ctx.meId || !finaliseFor(ctx) ||
    review.claimedBy !== (p.claimedBy ?? null) || review.estimateMinor !== p.targetMinor || review.paidMinor !== p.usedMinor || review.currency !== ctx.currency ||
    review.monthly !== p.monthly || review.dueOn !== (p.dueOn ?? null);
}

export type FinaliseCommand = Schemas["PlanCommand"];

/**
 * The PlanCommand as it's sent: this bill's total, against the version and month confirmed, and nothing else. A monthly
 * bill's month is its own ID; monthly, estimated and pooled are the command's defaults, which a finalise doesn't read.
 */
export function finaliseCommand(review: FinaliseReview, operationId: string): FinaliseCommand {
  return {
    id: operationId, version: review.version, month: review.month, action: "finalise", itemId: review.planId,
    amountMinor: review.totalMinor, monthly: false, estimated: false, pooled: false,
  };
}

// Sending --------------------------------------------------------------------------------------------------------------

export type FinaliseOutcome =
  | { kind: "done"; review: FinaliseReview; operationId: string; version: number }
  /** No definite answer: it stays frozen, to be sent again only as it was. */
  | { kind: "uncertain"; message: string }
  /** Not saved: the bill changed first. */
  | { kind: "stale"; message: string }
  /** Not saved: the bill or the caller's place in the group is gone. */
  | { kind: "gone" }
  /** Not saved: the ledger refused it. */
  | { kind: "refused"; message: string }
  /** The ledger answered, but its plan doesn't show the total confirmed: nothing is claimed as saved, and it's read again. */
  | { kind: "unconfirmed"; message: string }
  /** Not sent. */
  | { kind: "offline"; message: string }
  /** The screen that sent it is gone: whatever came back is nobody's to show. */
  | { kind: "closed" };

type Reply = { data?: Schemas["PlanDto"]; error?: unknown; response: Response };

/** The ledger's answer to `review`, sent as `operationId`. */
function answer(reply: Reply, review: FinaliseReview, operationId: string): FinaliseOutcome {
  const { data, error, response } = reply;
  const status = response.status;
  if (response.ok && data) {
    // The ledger's own plan after the write, for the month sent: this bill (the same month's, when it repeats), no longer an
    // estimate, at exactly the total and payments confirmed. Another month's bill of the same name is never taken for it.
    const bill = Array.isArray(data.items) ? data.items.find((i) => i.id === review.planId) : undefined;
    const confirmed = bill !== undefined && bill.kind === "bill" && bill.estimated === false && bill.amountMinor === review.totalMinor &&
      bill.usedMinor === review.paidMinor && bill.monthly === review.monthly && (bill.dueOn ?? null) === review.dueOn && data.month === review.month;
    if (confirmed && minor(data.version) && data.version > review.version) return { kind: "done", review, operationId, version: data.version };
    return { kind: "unconfirmed", message: FINALISE_MESSAGES.unconfirmed };
  }
  const problem = (typeof error === "object" && error !== null ? error : {}) as { code?: unknown; detail?: unknown };
  if (status === 409) return problem.code === "request_in_progress" ? { kind: "uncertain", message: FINALISE_MESSAGES.busy } : { kind: "stale", message: FINALISE_MESSAGES.stale };
  if (status === 403 || status === 404) return { kind: "gone" };
  // Only the ledger checking it and refusing it is definite. A 2xx without a body or the server failing may have committed,
  // and a 401, 408 or 429 means it wasn't looked at: none of those lets go of it.
  if (status === 400 || status === 422) {
    return { kind: "refused", message: typeof problem.detail === "string" && problem.detail.trim() ? problem.detail : "Kitty couldn't save that." };
  }
  return { kind: "uncertain", message: FINALISE_MESSAGES.uncertain };
}

/** A deep, frozen copy of a confirmed review: whoever made it can't change what's kept, shown or sent again. */
function kept(review: FinaliseReview): FinaliseReview {
  const copy = JSON.parse(JSON.stringify(review)) as FinaliseReview;
  Object.freeze(copy.figures);
  Object.freeze(copy.consequences);
  return Object.freeze(copy);
}

/**
 * Sends one bill's confirmed total for one account: one at a time, and one without a definite answer only ever again as it
 * was, with the same operation ID. `client` is the ledger client, `uuid` makes operation IDs, and `online` says whether to
 * send at all.
 */
export function createFinaliseSubmitter(deps: {
  client: Pick<LedgerClient, "POST">;
  groupId: string;
  planId: string;
  uuid(): string;
  online(): boolean;
}) {
  if (typeof deps?.client?.POST !== "function") throw new TypeError("Confirming a total needs the ledger client.");
  if (typeof deps.uuid !== "function" || typeof deps.online !== "function") throw new TypeError("Confirming a total needs operation IDs and to know it's online.");
  for (const [label, value] of [["group ID", deps.groupId], ["plan ID", deps.planId]] as const) {
    if (typeof value !== "string" || value.trim() === "") throw new TypeError(`Confirming a total needs a ${label}.`);
  }
  // Kept as text: nothing changed afterwards can change what a retry sends.
  let frozen: { id: string; text: string; review: FinaliseReview } | null = null;
  let out: Promise<FinaliseOutcome> | null = null;
  let closed = false;

  function send(write: { id: string; text: string; review: FinaliseReview }): Promise<FinaliseOutcome> {
    const request = (async (): Promise<Reply> => deps.client.POST("/groups/{groupId}/planning", {
      params: { path: { groupId: deps.groupId } },
      headers: { "Idempotency-Key": write.id },
      body: JSON.parse(write.text) as FinaliseCommand,
    }))();
    const result = request.then(
      (reply): FinaliseOutcome => {
        const outcome = answer(reply, write.review, write.id);
        if (outcome.kind !== "uncertain") frozen = null;
        return closed ? { kind: "closed" } : outcome;
      },
      (): FinaliseOutcome => (closed ? { kind: "closed" } : { kind: "uncertain", message: FINALISE_MESSAGES.uncertain }),
    ).finally(() => {
      out = null;
    });
    out = result;
    return result;
  }

  return {
    /** The total sent without a definite answer, if any, as it was sent: until it has one, nothing else can be sent. */
    get pending(): FinaliseReview | null {
      return frozen?.review ?? null;
    },
    get sending(): boolean {
      return out !== null;
    },
    /** Sends a confirmed total. A second tap while it's out gets the same answer; with one pending it's refused. */
    submit(review: FinaliseReview): Promise<FinaliseOutcome> {
      if (out) return out;
      if (closed) return Promise.resolve({ kind: "closed" });
      if (frozen) throw new Error("A total is still waiting for an answer: send it again as it was.");
      if (review?.planId !== deps.planId) throw new Error("That total is for another plan.");
      if (!deps.online()) return Promise.resolve({ kind: "offline", message: FINALISE_MESSAGES.offline });
      const copy = kept(review);
      const id = deps.uuid();
      if (typeof id !== "string" || id.trim() === "") throw new TypeError("Confirming a total needs an operation ID.");
      frozen = { id, text: JSON.stringify(finaliseCommand(copy, id)), review: copy }; // kept before it goes, so a lost answer can only be retried
      return send(frozen);
    },
    /** Sends the pending total again: the same body and operation ID. */
    retry(): Promise<FinaliseOutcome> {
      if (out) return out;
      if (closed) return Promise.resolve({ kind: "closed" });
      if (!frozen) throw new Error("There's no total waiting for an answer.");
      if (!deps.online()) return Promise.resolve({ kind: "offline", message: FINALISE_MESSAGES.offline });
      return send(frozen);
    },
    /** The screen is gone (closed, or another account): nothing more is sent, and no answer shows. */
    close() {
      closed = true;
    },
  };
}

export type FinaliseSubmitter = ReturnType<typeof createFinaliseSubmitter>;
