import type { PlanFailure, PlanResource, PlanResourceDetail, PlanUpdate, PlanWrite } from "@kitty/core";

/**
 * Phase 5: renaming and closing a pot, bill, budget or list from its own screen, over the typed plan update
 * (PATCH /groups/{groupId}/plans/{planId}). Type-only imports and money passed in, so plain Node can load this file as is.
 *
 * Offered only where PlanWriter would take it: to the plan's creator or the group's coordinator, on a plan that isn't
 * closed. The creator is never guessed: it's whoever recorded the plan's own creation entry in its history (PlanWriter
 * names the creator from that entry, and each month of a monthly bill is added in its creator's name). Without exactly one
 * such entry only the coordinator is offered it. A new name is trimmed, from 1 to 120 characters, as the ledger checks it.
 * A pot closes only once it holds nothing; a bill or budget closes whatever is paid or spent, and nothing recorded changes.
 * Closing can't be undone: the routes have no way to reopen a plan.
 *
 * Each change is confirmed first, with what it does, and sent once with its operation ID as the Idempotency-Key, against
 * the version on screen. One whose answer never came stays frozen and only ever goes again as it was. Nothing is queued.
 */

export type ManageKind = "rename" | "close";

/** The longest name the ledger keeps, after trimming. */
export const MAX_TITLE = 120;

export const MANAGE_MESSAGES = {
  offline: "Renaming and closing need a connection.",
  closed: "This is closed: it can't be renamed or closed again.",
  unavailable: "Only whoever started it, or the household's coordinator, can rename or close it.",
  title: `Enter a name from 1 to ${MAX_TITLE} characters.`,
  same: "That's already its name. Enter a different one.",
  unknownHeld: "Kitty can't tell what this pot holds, so it can't be closed here.",
  held: "Wait for what's being saved here to finish first.",
  ticks: "Wait for your ticks to sync before renaming or closing the list.",
  stale: "It changed. Check it and confirm again.",
  uncertain: "Kitty didn't confirm it. It may already be saved: send the very same one again (never saved twice), or refresh to check.",
  busy: "Still saving that. Try again in a moment.",
  unconfirmed: "Kitty answered, but it doesn't show that change. Check it below.",
} as const;

export type ManageMoney = { format(minor: number, currency: string): string };

type PlanEvent = PlanResourceDetail["activity"][number];

/** Everything renaming or closing is checked against: the plan as the ledger last showed it, and who may manage it. */
export type ManageContext = {
  planId: string;
  kind: PlanResource["kind"];
  title: string;
  version: number;
  meId: string;
  /** Whoever recorded the plan's creation entry, or null when the history doesn't say exactly one person. */
  creatorId: string | null;
  /** The group's coordinator as the group read names them, or null. */
  coordinatorId: string | null;
  closed: boolean;
  /** What a pot holds, as the ledger counts it; null when that isn't a usable figure. Zero for anything else. */
  heldMinor: number | null;
  pledgedMinor: number;
  currency: string;
  monthly: boolean;
  /** A monthly bill's place in its series: the first month (whose name new months copy), a later one, or not known. */
  series: "first" | "later" | null;
};

const minor = (v: unknown): v is number => Number.isSafeInteger(v);
const filled = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** The entries PlanWriter and the planning calendar record when a plan, or a month of a monthly bill, is made. */
const CREATED = new Set(["bill", "collection", "goal", "budget", "list", "scheduled"]);

/** The plan's own creation entry in its history, or null when there isn't exactly one. */
export function creationOf(planId: string, activity: readonly PlanEvent[] | null | undefined): PlanEvent | null {
  const made = (activity ?? []).filter((e) => e.itemId === planId && CREATED.has(e.action) && filled(e.actorId));
  return made.length === 1 ? made[0]! : null;
}

/** A pot's, bill's or budget's context from its details (a DetailContext will do) and the group's coordinator. */
export function manageContext(
  source: { version: number; meId: string; currency: string; plan: PlanResource; activity: readonly PlanEvent[] },
  coordinatorId: string | null,
): ManageContext {
  const p = source.plan;
  const made = creationOf(p.id, source.activity);
  const monthly = p.kind === "bill" && p.monthly === true;
  return {
    planId: p.id,
    kind: p.kind,
    title: p.title,
    version: source.version,
    meId: source.meId,
    creatorId: made?.actorId ?? null,
    coordinatorId: filled(coordinatorId) ? coordinatorId : null,
    closed: p.closed === true,
    heldMinor: p.kind !== "pot" ? 0 : minor(p.usedMinor) && p.usedMinor >= 0 ? p.usedMinor : null,
    pledgedMinor: minor(p.pledgedMinor) && p.pledgedMinor > 0 ? p.pledgedMinor : 0,
    currency: source.currency.trim(),
    monthly,
    series: !monthly ? null : made?.action === "scheduled" ? "later" : made?.action === "bill" ? "first" : null,
  };
}

/** A list's context, from what its screen keeps of it (no money, no history) and the group's coordinator. */
export function listManageContext(
  list: { planId: string; title: string; version: number; meId: string; creatorId: string | null; closed: boolean },
  coordinatorId: string | null,
): ManageContext {
  return {
    planId: list.planId, kind: "list", title: list.title, version: list.version, meId: list.meId,
    creatorId: filled(list.creatorId) ? list.creatorId : null, coordinatorId: filled(coordinatorId) ? coordinatorId : null,
    closed: list.closed, heldMinor: 0, pledgedMinor: 0, currency: "", monthly: false, series: null,
  };
}

/** PlanWriter's manager: the plan's creator or the group's coordinator, each only as the ledger's own data names them. */
export function isManager(m: ManageContext): boolean {
  return filled(m.meId) && ((m.creatorId !== null && m.creatorId === m.meId) || (m.coordinatorId !== null && m.coordinatorId === m.meId));
}

/** What the caller may do here, by the ledger's rules: nothing on a closed plan, and a pot closes only once it's empty. */
export function manageFor(m: ManageContext): ManageKind[] {
  if (m.closed || !isManager(m)) return [];
  return m.kind === "pot" && m.heldMinor !== 0 ? ["rename"] : ["rename", "close"];
}

const NOUNS: Record<PlanResource["kind"], string> = { pot: "pot", bill: "bill", budget: "budget", list: "list" };
/** "this pot", "this list". */
export const nounOf = (m: ManageContext) => `this ${NOUNS[m.kind]}`;

function shower(m: ManageContext, money: ManageMoney) {
  return (amount: number) => {
    try {
      return money.format(amount, m.currency);
    } catch {
      return `${amount} ${m.currency} minor units`;
    }
  };
}

/** Why a manager can't close this pot, or null: what it holds has to go back or be spent first. */
export function manageWithheld(m: ManageContext, money: ManageMoney): string | null {
  if (m.closed || !isManager(m) || m.kind !== "pot" || m.heldMinor === 0) return null;
  if (m.heldMinor === null) return MANAGE_MESSAGES.unknownHeld;
  return `This pot holds ${shower(m, money)(m.heldMinor)}. Give it back or spend it before closing: only an empty pot can be closed.`;
}

/** Everything the person confirms before anything is sent, and the body it becomes, less the operation ID. */
export type ManageReview = {
  planId: string;
  kind: ManageKind;
  /** The version on screen: what it's checked against, and sent with. */
  version: number;
  /** The caller, as the plan named them. */
  by: string;
  /** Its name on screen, and the new one for a rename. */
  title: string;
  newTitle: string | null;
  body: Omit<PlanUpdate, "id">;
  heading: string;
  consequences: string[];
  /** All of it, read out as one. */
  summary: string;
};

const nameOf = (title: string) => title.trim() || "Untitled";

function done(m: ManageContext, kind: ManageKind, newTitle: string | null, body: Omit<PlanUpdate, "id">, heading: string, consequences: string[]): ManageReview {
  return {
    planId: m.planId, kind, version: m.version, by: m.meId, title: m.title, newTitle, body, heading, consequences,
    summary: [`Check before saving: ${heading}.`, ...consequences].join(" "),
  };
}

/** The rename the person confirms, or what to fix first. */
export function renameReview(m: ManageContext, text: string): ManageReview | { error: string } {
  if (!manageFor(m).includes("rename")) return { error: m.closed ? MANAGE_MESSAGES.closed : MANAGE_MESSAGES.unavailable };
  const title = typeof text === "string" ? text.trim() : "";
  if (title.length < 1 || title.length > MAX_TITLE) return { error: MANAGE_MESSAGES.title };
  if (title === m.title.trim()) return { error: MANAGE_MESSAGES.same };
  const series = !m.monthly ? []
    : m.series === "first" ? ["This is the first month of a monthly bill: months already added keep their names, and months added from now on take the new one."]
      : m.series === "later" ? ["Only this month's bill gets the new name: other months keep theirs, and new months are named after the first month."]
        : ["Only this month's bill gets the new name: months already added keep theirs."];
  return done(m, "rename", title, { version: m.version, title }, `Rename ${nameOf(m.title)} to ${title}`, [
    ...series,
    `Everyone in the group will see the new name. ${m.kind === "list" ? "Its items, shops and history" : "Its figures and history"} stay as they are, and no money moves.`,
  ]);
}

/** The close the person confirms, or why it can't be done. */
export function closeReview(m: ManageContext, money: ManageMoney): ManageReview | { error: string } {
  if (!manageFor(m).includes("close")) {
    return { error: m.closed ? MANAGE_MESSAGES.closed : manageWithheld(m, money) ?? MANAGE_MESSAGES.unavailable };
  }
  const show = shower(m, money);
  const forGood = `This can't be undone: a closed ${NOUNS[m.kind]} can't be reopened or renamed.`;
  const what: string[] = (() => {
    switch (m.kind) {
      case "pot":
        return [
          "Nothing more can be added, pledged or spent. It holds nothing, so no money moves and nobody owes anything.",
          ...(m.pledgedMinor > 0 ? [`Pledges (${show(m.pledgedMinor)}) were never money: nothing is collected or owed for them.`] : []),
          "Its history stays as it is.",
        ];
      case "bill":
        return [
          "Nothing more can be paid or claimed on it. No money moves: payments already recorded stay, and so does who owes whom from them.",
          ...(m.monthly ? ["Only this month's bill closes: the monthly bill carries on, and new months are still added."] : []),
          "Its history stays as it is.",
        ];
      case "budget":
        return ["No money moves: expenses already recorded stay as they are, and nobody owes anything new.", "Its history stays as it is."];
      case "list":
        return [
          "Nothing more can be added, ticked, reordered or shopped. Its items stay as they are, and shops already recorded stay with their expenses.",
        ];
    }
  })();
  return done(m, "close", null, { version: m.version, closed: true }, `Close ${nameOf(m.title)}`, [forGood, ...what]);
}

// The group's focused editor ---------------------------------------------------------------------------------------------

/**
 * What the typed routes and these screens can't do, so the group's focused editor (/groups/{groupId}/planning?action=…)
 * does it over the ledger's PlanCommand, confirmed there first: stopping a monthly bill, for its creator or the group's
 * coordinator (the planning board's own rule), and reversing one of the caller's own entries that no screen here reverses
 * (a bill's payments and links, a pot's pledges; a pot's money entries are PotCorrections').
 */
export type EditorAction = "stop" | "reverse";

/** Per kind, the caller's own entries the focused editor reverses. */
export const EDITOR_REVERSES: Readonly<Partial<Record<PlanResource["kind"], readonly string[]>>> = { bill: ["pay", "link"], pot: ["pledge"] };

/** The caller's own standing entries on this plan that only the focused editor reverses. */
export function editorEntries(m: ManageContext, activity: readonly PlanEvent[] | null | undefined): PlanEvent[] {
  const kinds = EDITOR_REVERSES[m.kind] ?? [];
  if (m.closed || !filled(m.meId)) return [];
  return (activity ?? []).filter((e) => e.itemId === m.planId && e.actorId === m.meId && e.reversed === false && kinds.includes(e.action));
}

/** What the plan's details hand over to the focused editor, by the ledger's rules as the details read them. */
export function editorFor(m: ManageContext, activity: readonly PlanEvent[] | null | undefined): EditorAction[] {
  return [
    ...(m.monthly && isManager(m) ? (["stop"] as const) : []),
    ...(editorEntries(m, activity).length > 0 ? (["reverse"] as const) : []),
  ];
}

/** A confirmed change goes only against the plan as it's on screen, by the same person: otherwise they confirm again. */
export function manageStale(review: ManageReview, m: ManageContext): boolean {
  return review.planId !== m.planId || review.version !== m.version || review.by !== m.meId || review.title !== m.title ||
    !manageFor(m).includes(review.kind);
}

/** Whether the ledger's answer shows the change confirmed: renamed exactly so, or closed, at a newer version. */
export function manageShown(review: ManageReview, detail: PlanResourceDetail): boolean {
  const p = detail?.plan;
  if (!p || p.id !== review.planId || !minor(detail.version) || detail.version <= review.version) return false;
  return review.kind === "rename" ? p.title === review.newTitle : p.closed === true;
}

// Sending --------------------------------------------------------------------------------------------------------------

export type ManageOutcome =
  | { kind: "done"; detail: PlanResourceDetail; review: ManageReview; operationId: string }
  /** No definite answer: it stays frozen, to be sent again only as it was. */
  | { kind: "uncertain"; message: string }
  /** Not saved: the plan changed first. */
  | { kind: "stale"; message: string }
  /** Not saved: the plan or the caller's place in the group is gone. */
  | { kind: "gone" }
  /** Not saved: the ledger refused it. */
  | { kind: "refused"; message: string }
  /** The ledger answered, but its plan doesn't show the change: nothing is called saved, and it's read again. */
  | { kind: "unconfirmed"; message: string }
  /** Not sent. */
  | { kind: "offline"; message: string }
  /** The screen that sent it is gone: whatever came back is nobody's to show. */
  | { kind: "closed" };

type Failure = { kind?: PlanFailure; status?: number; code?: string; problem?: { detail?: unknown } };

function outcome(e: unknown): Extract<ManageOutcome, { kind: "uncertain" | "stale" | "gone" | "refused" }> {
  const f = (typeof e === "object" && e !== null ? e : {}) as Failure;
  switch (f.kind) {
    case "conflict":
      return f.code === "request_in_progress" ? { kind: "uncertain", message: MANAGE_MESSAGES.busy } : { kind: "stale", message: MANAGE_MESSAGES.stale };
    case "forbidden":
    case "not-found":
      return { kind: "gone" };
    case "http": {
      // Only the ledger checking it and refusing it is definite. A 2xx without a body or the server failing may have
      // committed, and a 401, 408 or 429 means it wasn't looked at: none of those lets go of it.
      const detail = f.problem?.detail;
      if (f.status === 400 || f.status === 422) return { kind: "refused", message: typeof detail === "string" && detail.trim() ? detail : "Kitty couldn't save that." };
      return { kind: "uncertain", message: MANAGE_MESSAGES.uncertain };
    }
    default:
      return { kind: "uncertain", message: MANAGE_MESSAGES.uncertain };
  }
}

/** A deep, frozen copy of a confirmed review: whoever made it can't change what's kept, shown or sent again. */
function kept(review: ManageReview): ManageReview {
  const copy = JSON.parse(JSON.stringify(review)) as ManageReview;
  Object.freeze(copy.body);
  Object.freeze(copy.consequences);
  return Object.freeze(copy);
}

/**
 * Sends one plan's renames and closes for one account: one at a time, and one without a definite answer only ever again
 * as it was. `update` is planResources' update for the plan's group, and `online` says whether to send at all.
 */
export function createManageSubmitter(deps: { update(planId: string, draft: PlanUpdate): PlanWrite; planId: string; online(): boolean }) {
  if (typeof deps?.update !== "function") throw new TypeError("Renaming and closing need the typed plan client.");
  if (typeof deps.online !== "function") throw new TypeError("Renaming and closing need to know they're online.");
  if (!filled(deps.planId)) throw new TypeError("Renaming and closing need a plan ID.");
  let frozen: { write: PlanWrite; review: ManageReview } | null = null;
  let out: Promise<ManageOutcome> | null = null;
  let closed = false;

  function send(write: PlanWrite, review: ManageReview): Promise<ManageOutcome> {
    const answer = write.send().then(
      (detail): ManageOutcome => {
        frozen = null;
        if (closed) return { kind: "closed" };
        return manageShown(review, detail)
          ? { kind: "done", detail, review, operationId: write.id }
          : { kind: "unconfirmed", message: MANAGE_MESSAGES.unconfirmed };
      },
      (e): ManageOutcome => {
        const result = outcome(e);
        if (result.kind !== "uncertain") frozen = null;
        return closed ? { kind: "closed" } : result;
      },
    ).finally(() => {
      out = null;
    });
    out = answer;
    return answer;
  }

  return {
    /** The change sent without a definite answer, if any, frozen as it was sent: until it has one, nothing else can be sent. */
    get pending(): ManageReview | null {
      return frozen?.review ?? null;
    },
    get sending(): boolean {
      return out !== null;
    },
    /** Sends a confirmed change. A second tap while it's out gets the same answer; with one pending it's refused. */
    submit(review: ManageReview): Promise<ManageOutcome> {
      if (out) return out;
      if (closed) return Promise.resolve({ kind: "closed" });
      if (frozen) throw new Error("A change is still waiting for an answer: send it again as it was.");
      if (review?.planId !== deps.planId) throw new Error("That change is for another plan.");
      if (!deps.online()) return Promise.resolve({ kind: "offline", message: MANAGE_MESSAGES.offline });
      const copy = kept(review);
      const write = deps.update(deps.planId, { ...copy.body });
      frozen = { write, review: copy }; // kept before it goes, so a lost answer can only be retried
      return send(write, copy);
    },
    /** Sends the pending change again: the same body and operation ID. */
    retry(): Promise<ManageOutcome> {
      if (out) return out;
      if (closed) return Promise.resolve({ kind: "closed" });
      if (!frozen) throw new Error("There's no change waiting for an answer.");
      if (!deps.online()) return Promise.resolve({ kind: "offline", message: MANAGE_MESSAGES.offline });
      return send(frozen.write, frozen.review);
    },
    /** The screen is gone (closed, or another account): nothing more is sent, and no answer shows. */
    close() {
      closed = true;
    },
  };
}

export type ManageSubmitter = ReturnType<typeof createManageSubmitter>;
