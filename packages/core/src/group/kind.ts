// Self-contained on purpose: no imports, so Node can load this file directly and mobile and web read one source.
// Presentation defaults only. No amounts, no permissions: the ledger decides who may do what and does every sum.

export const GROUP_KINDS = Object.freeze(["casual", "household"] as const);
export type GroupKind = (typeof GROUP_KINDS)[number];

export type GroupSection = "expenses" | "plans" | "settle" | "people" | "activity" | "more";
/** A list holds no money. */
export type PlanShape = "pot" | "budget" | "bill" | "list";
/** "table" is a bill split live at the table. */
export type FunFeature = "table" | "roulette" | "wrapped";
/** A reminder is a person's own opt-in, never a group setting. */
export type SuggestionShape = PlanShape | "reminder";

/** A starting point the person picks and then confirms. Nothing is created, subscribed or charged by suggesting it. */
export type GroupSuggestion = {
  readonly id: string;
  readonly shape: SuggestionShape;
  readonly title: string;
  readonly monthly: boolean;
  /** "me": only the person who turns it on gets it. */
  readonly scope: "group" | "me";
};

export type GroupDefaults = {
  readonly kind: GroupKind;
  /** Where the group opens: casual on the table, expenses first; household on the fridge, plans first. */
  readonly home: "table" | "fridge";
  readonly sections: readonly GroupSection[];
  /** "shares" is proportional; the preview flag means each person's share is shown before anything is confirmed. */
  readonly split: { readonly method: "equal" | "shares"; readonly previewBeforeConfirm: boolean };
  readonly planShapes: readonly PlanShape[];
  readonly suggestions: readonly GroupSuggestion[];
  /** Same features either way; only where they sit changes. */
  readonly fun: { readonly features: readonly FunFeature[]; readonly placement: "sections" | "more" };
  readonly wording: { readonly name: string; readonly home: string; readonly sections: Readonly<Record<GroupSection, string>> };
};

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

const planShapes: PlanShape[] = ["pot", "budget", "bill", "list"];
const fun: FunFeature[] = ["table", "roulette", "wrapped"];
const sections: Record<GroupSection, string> = {
  expenses: "Expenses", plans: "Plans", settle: "Settle up", people: "People", activity: "Activity", more: "More",
};
const suggest = (id: string, shape: SuggestionShape, title: string, monthly = false, scope: "group" | "me" = "group"): GroupSuggestion =>
  ({ id, shape, title, monthly, scope });

const DEFAULTS: Readonly<Record<GroupKind, GroupDefaults>> = deepFreeze<Record<GroupKind, GroupDefaults>>({
  casual: {
    kind: "casual",
    home: "table",
    sections: ["expenses", "plans", "settle", "people", "activity", "more"],
    split: { method: "equal", previewBeforeConfirm: false },
    planShapes: [...planShapes],
    suggestions: [
      suggest("trip-pot", "pot", "Trip pot"),
      suggest("trip-budget", "budget", "Trip budget"),
      suggest("bring-list", "list", "Bring list"),
    ],
    fun: { features: [...fun], placement: "sections" },
    wording: { name: "Casual", home: "Table", sections: { ...sections } },
  },
  household: {
    kind: "household",
    home: "fridge",
    sections: ["plans", "expenses", "settle", "people", "activity", "more"],
    split: { method: "shares", previewBeforeConfirm: true },
    planShapes: [...planShapes],
    suggestions: [
      suggest("rent", "bill", "Rent", true),
      suggest("utilities", "bill", "Utilities", true),
      suggest("grocery-budget", "budget", "Monthly groceries", true),
      suggest("shopping-list", "list", "Shopping list"),
      suggest("house-pot", "pot", "House pot"),
      suggest("bill-reminder", "reminder", "Remind me when a bill is due", false, "me"),
    ],
    fun: { features: [...fun], placement: "more" },
    wording: { name: "Household", home: "Fridge", sections: { ...sections } },
  },
});

export function isGroupKind(value: unknown): value is GroupKind {
  return value === "casual" || value === "household";
}

/** The same frozen value every call. Throws on anything but a known kind rather than guessing one. */
export function groupDefaults(kind: GroupKind): GroupDefaults {
  if (!isGroupKind(kind)) throw new TypeError(`Unknown group kind: ${typeof kind === "string" ? JSON.stringify(kind) : typeof kind}`);
  return DEFAULTS[kind];
}

/** Where opening a group lands, as the app route and as a URL path. A household opens on its plans; casual, a kind this
 * app doesn't know and a group cached before kinds open on the group itself. Only the landing changes: every screen
 * inside a group, its Expenses included, stays where it is. */
export type GroupEntry = { readonly pathname: "/groups/[id]" | "/groups/[id]/planning"; readonly path: string };

export function groupEntry(group: { readonly id: string; readonly kind?: unknown }): GroupEntry {
  const household = group.kind === "household";
  return {
    pathname: household ? "/groups/[id]/planning" : "/groups/[id]",
    path: `/groups/${encodeURIComponent(group.id)}${household ? "/planning" : ""}`,
  };
}

/** A switch between kinds, worded once for both apps and shown before anyone confirms it. Words only: the ledger decides
 * who may switch, refuses while pots hold money and expires the invites. */
export type GroupKindSwitch = {
  readonly to: GroupKind;
  readonly offer: string;
  readonly title: string;
  readonly consequences: readonly string[];
  readonly confirm: string;
  readonly keep: string;
  readonly done: string;
};

const INVITES = "Open invites to this group expire. Send new ones after switching.";
const CREATOR = "Only the person who created the group can make it a household.";
const COORDINATOR = "Only the coordinator can switch a household back to Casual, and only once every pot is empty.";

/** Throws on anything but a known kind, like groupDefaults. */
export function groupKindSwitch(to: GroupKind): GroupKindSwitch {
  const name = groupDefaults(to).wording.name;
  const from = groupDefaults(to === "household" ? "casual" : "household").wording.name;
  return deepFreeze({
    to,
    offer: `Switch to ${name}`,
    title: `Switch to ${name}?`,
    consequences: to === "household" ? [INVITES, CREATOR, COORDINATOR] : [INVITES, COORDINATOR, CREATOR],
    confirm: `Yes, switch to ${name}`,
    keep: `Keep ${from}`,
    done: `This group is now ${name}.`,
  });
}

/** What to say when a switch didn't happen, from the ledger's status (0 when it couldn't be reached). Never the ledger's
 * own detail, which can name other members and amounts. */
export function groupKindSwitchError(status: number, to: GroupKind): string {
  switch (status) {
    case 0: return "Couldn't reach Kitty. Check your connection, then refresh to see whether the group switched.";
    case 401: return "Your session ended. Sign in again, then try the switch again.";
    case 403: return to === "household" ? "Only the person who created this group can make it a household." : "Only the coordinator can switch this household back to Casual.";
    case 404: return "This group is no longer available to you.";
    case 409: return to === "household" ? "This group changed. Refresh and check its type before trying again." : "Empty every pot first, then switch back to Casual. Refresh to check what's still held.";
    default: return "Kitty couldn't switch this group. Refresh and try again.";
  }
}
