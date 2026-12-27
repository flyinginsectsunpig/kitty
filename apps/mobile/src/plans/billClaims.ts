import type { LedgerClient, Schemas } from "@kitty/api-client";
import type { DetailContext } from "./planActions";

/**
 * Phase 5: saying you'll handle a bill, and letting go of that claim, from its details. Type-only imports, so plain Node
 * can load this file as is.
 *
 * The typed plan routes don't take a claim, so it goes as the ledger's own PlanCommand to POST /groups/{groupId}/planning,
 * against the version and month on screen. A claim moves no money: nothing is paid, recorded or owed. It's offered only
 * where the ledger would take it: a claim on an open bill nobody has claimed that's still unpaid or an estimate; a release
 * to whoever holds the claim, or to the household's coordinator as the group read says so. (The ledger also lets a bill's
 * creator release; the details carry no creator, so that's never guessed at here.) Each is confirmed first and sent once
 * with its operation ID as the Idempotency-Key; one whose answer never came stays frozen and only ever goes again as it was.
 */

export type ClaimKind = "claim" | "release";

export const CLAIM_NAMES: Record<ClaimKind, string> = { claim: "I'll handle it", release: "Release the claim" };

export const CLAIM_MESSAGES = {
  offline: "Claiming or releasing a bill needs a connection.",
  closed: "This bill is closed: it can't be claimed or released.",
  unavailable: "That can't be done on this bill.",
  stale: "The bill changed. Check it and confirm again.",
  uncertain: "Kitty didn't confirm it. It may already be saved: send the very same one again (never saved twice), or refresh to check.",
  busy: "Still saving that. Try again in a moment.",
  unconfirmed: "Kitty answered, but the bill doesn't show that change. Check it below.",
} as const;

const minor = (v: unknown): v is number => Number.isSafeInteger(v);

/** Whoever a member ID is, as a sentence starts mid-way: their name, or a former member. */
function name(ctx: DetailContext, memberId: string): string {
  return ctx.members.find((m) => m.id === memberId)?.name ?? "a former member";
}

/** Whether the caller is the household's coordinator, by the group as last read: never assumed. */
function coordinates(ctx: DetailContext): boolean {
  return ctx.household && typeof ctx.coordinatorId === "string" && ctx.coordinatorId === ctx.meId;
}

/** The claim change the caller may make on this plan, by the ledger's rules: none on anything but an open bill. */
export function claimFor(ctx: DetailContext): ClaimKind | null {
  const p = ctx.plan;
  if (p.kind !== "bill" || p.closed) return null;
  if (p.claimedBy == null) return p.estimated || (minor(p.remainingMinor) && p.remainingMinor > 0) ? "claim" : null;
  return p.claimedBy === ctx.meId || coordinates(ctx) ? "release" : null;
}

/** Everything the person confirms before anything is sent. */
export type ClaimReview = {
  planId: string;
  kind: ClaimKind;
  /** The plan's version and month on screen: what it's checked against, and sent with. */
  version: number;
  month: string;
  /** The caller: who a claim names. */
  by: string;
  /** Whose claim a release lets go of; null for a claim. */
  claimant: string | null;
  /** "You'll handle Electricity". */
  heading: string;
  consequences: string[];
  /** All of it, read out as one. */
  summary: string;
};

/** The review the person confirms, or why it can't be done. */
export function claimReview(ctx: DetailContext, kind: ClaimKind): ClaimReview | { error: string } {
  const p = ctx.plan;
  if (claimFor(ctx) !== kind) return { error: p.kind === "bill" && p.closed ? CLAIM_MESSAGES.closed : CLAIM_MESSAGES.unavailable };
  const title = p.title.trim() || "this bill";
  const nothing = "Nothing is paid or recorded, and nobody owes anything.";
  const [heading, consequences]: [string, string[]] = kind === "claim"
    ? [`You'll handle ${title}`, [
      "Everyone in the group will see you're handling it.",
      `Claiming doesn't pay it. ${nothing}`,
      "Record a payment once it's paid.",
    ]]
    : p.claimedBy === ctx.meId
      ? [`Release your claim on ${title}`, [
        "Nobody will be shown as handling it until someone claims it.",
        `${nothing} Payments already recorded stay.`,
      ]]
      : [`Release ${name(ctx, p.claimedBy!)}'s claim on ${title}`, [
        `As the household's coordinator, you're letting go of ${name(ctx, p.claimedBy!)}'s claim: nobody will be shown as handling it until someone claims it.`,
        `${nothing} Payments already recorded stay.`,
      ]];
  return {
    planId: p.id, kind, version: ctx.version, month: ctx.month, by: ctx.meId, claimant: kind === "release" ? p.claimedBy! : null,
    heading, consequences, summary: [`Check before saving: ${heading}.`, ...consequences].join(" "),
  };
}

/** A confirmed claim change goes only against the bill as it's on screen: otherwise the person confirms again. */
export function claimStale(review: ClaimReview, ctx: DetailContext): boolean {
  return review.planId !== ctx.plan.id || review.version !== ctx.version || review.month !== ctx.month || review.by !== ctx.meId
    || claimFor(ctx) !== review.kind || (review.kind === "release" && review.claimant !== ctx.plan.claimedBy);
}

export type ClaimCommand = Schemas["PlanCommand"];

/** The PlanCommand as it's sent: the claim or release of this bill, against the version and month confirmed, and no money. */
export function claimCommand(review: ClaimReview, operationId: string): ClaimCommand {
  return {
    id: operationId, version: review.version, month: review.month, action: review.kind, itemId: review.planId,
    amountMinor: 0, monthly: false, estimated: false, pooled: false,
  };
}

// Sending --------------------------------------------------------------------------------------------------------------

export type ClaimOutcome =
  | { kind: "done"; review: ClaimReview; operationId: string; version: number }
  /** No definite answer: it stays frozen, to be sent again only as it was. */
  | { kind: "uncertain"; message: string }
  /** Not saved: the bill changed first. */
  | { kind: "stale"; message: string }
  /** Not saved: the bill or the caller's place in the group is gone. */
  | { kind: "gone" }
  /** Not saved: the ledger refused it. */
  | { kind: "refused"; message: string }
  /** The ledger answered, but its plan doesn't show the change: nothing is claimed as saved, and it's read again. */
  | { kind: "unconfirmed"; message: string }
  /** Not sent. */
  | { kind: "offline"; message: string }
  /** The screen that sent it is gone: whatever came back is nobody's to show. */
  | { kind: "closed" };

type Reply = { data?: Schemas["PlanDto"]; error?: unknown; response: Response };

/** The ledger's answer to `review`, sent as `operationId`. */
function answer(reply: Reply, review: ClaimReview, operationId: string): ClaimOutcome {
  const { data, error, response } = reply;
  const status = response.status;
  if (response.ok && data) {
    // The ledger's own plan after the write: the bill, claimed by the caller or by nobody, at a newer version.
    const bill = Array.isArray(data.items) ? data.items.find((i) => i.id === review.planId) : undefined;
    const held = bill !== undefined && bill.kind === "bill" && (bill.claimedBy ?? null) === (review.kind === "claim" ? review.by : null);
    if (held && minor(data.version) && data.version > review.version) return { kind: "done", review, operationId, version: data.version };
    return { kind: "unconfirmed", message: CLAIM_MESSAGES.unconfirmed };
  }
  const problem = (typeof error === "object" && error !== null ? error : {}) as { code?: unknown; detail?: unknown };
  if (status === 409) return problem.code === "request_in_progress" ? { kind: "uncertain", message: CLAIM_MESSAGES.busy } : { kind: "stale", message: CLAIM_MESSAGES.stale };
  if (status === 403 || status === 404) return { kind: "gone" };
  // Only the ledger checking it and refusing it is definite. A 2xx without a body or the server failing may have committed,
  // and a 401, 408 or 429 means it wasn't looked at: none of those lets go of it.
  if (status === 400 || status === 422) {
    return { kind: "refused", message: typeof problem.detail === "string" && problem.detail.trim() ? problem.detail : "Kitty couldn't save that." };
  }
  return { kind: "uncertain", message: CLAIM_MESSAGES.uncertain };
}

/** A deep, frozen copy of a confirmed review: whoever made it can't change what's kept, shown or sent again. */
function kept(review: ClaimReview): ClaimReview {
  const copy = JSON.parse(JSON.stringify(review)) as ClaimReview;
  Object.freeze(copy.consequences);
  return Object.freeze(copy);
}

/**
 * Sends one bill's claim changes for one account: one at a time, and one without a definite answer only ever again as it
 * was, with the same operation ID. `client` is the ledger client, `uuid` makes operation IDs, and `online` says whether to
 * send at all.
 */
export function createClaimSubmitter(deps: {
  client: Pick<LedgerClient, "POST">;
  groupId: string;
  planId: string;
  uuid(): string;
  online(): boolean;
}) {
  if (typeof deps?.client?.POST !== "function") throw new TypeError("Claims need the ledger client.");
  if (typeof deps.uuid !== "function" || typeof deps.online !== "function") throw new TypeError("Claims need operation IDs and to know they're online.");
  for (const [label, value] of [["group ID", deps.groupId], ["plan ID", deps.planId]] as const) {
    if (typeof value !== "string" || value.trim() === "") throw new TypeError(`Claims need a ${label}.`);
  }
  // Kept as text: nothing changed afterwards can change what a retry sends.
  let frozen: { id: string; text: string; review: ClaimReview } | null = null;
  let out: Promise<ClaimOutcome> | null = null;
  let closed = false;

  function send(write: { id: string; text: string; review: ClaimReview }): Promise<ClaimOutcome> {
    const request = (async (): Promise<Reply> => deps.client.POST("/groups/{groupId}/planning", {
      params: { path: { groupId: deps.groupId } },
      headers: { "Idempotency-Key": write.id },
      body: JSON.parse(write.text) as ClaimCommand,
    }))();
    const result = request.then(
      (reply): ClaimOutcome => {
        const outcome = answer(reply, write.review, write.id);
        if (outcome.kind !== "uncertain") frozen = null;
        return closed ? { kind: "closed" } : outcome;
      },
      (): ClaimOutcome => (closed ? { kind: "closed" } : { kind: "uncertain", message: CLAIM_MESSAGES.uncertain }),
    ).finally(() => {
      out = null;
    });
    out = result;
    return result;
  }

  return {
    /** The claim change sent without a definite answer, if any, as it was sent: until it has one, nothing else can be sent. */
    get pending(): ClaimReview | null {
      return frozen?.review ?? null;
    },
    get sending(): boolean {
      return out !== null;
    },
    /** Sends a confirmed claim change. A second tap while it's out gets the same answer; with one pending it's refused. */
    submit(review: ClaimReview): Promise<ClaimOutcome> {
      if (out) return out;
      if (closed) return Promise.resolve({ kind: "closed" });
      if (frozen) throw new Error("A claim change is still waiting for an answer: send it again as it was.");
      if (review?.planId !== deps.planId) throw new Error("That claim is for another plan.");
      if (!deps.online()) return Promise.resolve({ kind: "offline", message: CLAIM_MESSAGES.offline });
      const copy = kept(review);
      const id = deps.uuid();
      if (typeof id !== "string" || id.trim() === "") throw new TypeError("Claims need an operation ID.");
      frozen = { id, text: JSON.stringify(claimCommand(copy, id)), review: copy }; // kept before it goes, so a lost answer can only be retried
      return send(frozen);
    },
    /** Sends the pending claim change again: the same body and operation ID. */
    retry(): Promise<ClaimOutcome> {
      if (out) return out;
      if (closed) return Promise.resolve({ kind: "closed" });
      if (!frozen) throw new Error("There's no claim change waiting for an answer.");
      if (!deps.online()) return Promise.resolve({ kind: "offline", message: CLAIM_MESSAGES.offline });
      return send(frozen);
    },
    /** The screen is gone (closed, or another account): nothing more is sent, and no answer shows. */
    close() {
      closed = true;
    },
  };
}

export type ClaimSubmitter = ReturnType<typeof createClaimSubmitter>;
