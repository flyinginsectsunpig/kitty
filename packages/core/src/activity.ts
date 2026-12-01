import { formatMoney, isSupported } from "@kitty/money";

/** The parts of an audit snapshot the activity feed shows. */
export type ActivitySnapshot = {
  description?: string;
  displayName?: string;
  name?: string;
  amountMinor?: number;
  currency?: string;
  /** Set on an expense a repeating schedule added. */
  recurringScheduleId?: string;
  /** A member's account, if they have one. */
  userId?: string | null;
} | null;

/** The fields of a ledger activity entry the sentence needs. */
export type ActivityEntry = {
  actorDisplayName: string;
  actorUserId: string;
  entityType: string;
  action: string;
  before: unknown;
  after: unknown;
};

/**
 * One line of the activity feed: "You created expense "Petrol" (R 600,00)", "Sam joined the group".
 * `meUserId` is the signed-in person's account id (null when unknown: everyone is named).
 */
export function activitySentence(a: ActivityEntry, meUserId: string | null): string {
  const actor = a.actorUserId === meUserId ? "You" : a.actorDisplayName;
  const before = a.before as ActivitySnapshot;
  const snapshot = (a.after ?? a.before) as ActivitySnapshot;
  // Joining is either a new member for yourself, or claiming a placeholder through an invite (no account → yours).
  const becameMine = snapshot?.userId === a.actorUserId && (a.action === "created" || (a.action === "updated" && !before?.userId));
  if (a.entityType === "member" && becameMine) return `${actor} joined the group`;
  return `${actor} ${a.action} ${describeActivity(a.entityType, snapshot)}`;
}

/** What an activity entry was about, in words: `expense "Petrol" (R 600,00)`, `a payment (R 5,00)`, `Sam`. */
export function describeActivity(entityType: string, snapshot: ActivitySnapshot): string {
  if (!snapshot) return entityType;
  const amount =
    typeof snapshot.amountMinor === "number" && snapshot.currency && isSupported(snapshot.currency)
      ? ` (${formatMoney(snapshot.amountMinor, snapshot.currency)})`
      : "";
  switch (entityType) {
    case "expense":
      return `expense "${snapshot.description ?? ""}"${amount}${snapshot.recurringScheduleId ? ", added automatically" : ""}`;
    case "recurring":
      return `repeating expense "${snapshot.description ?? ""}"${amount}`;
    case "settlement":
      return `a payment${amount}`;
    case "member":
      return `${snapshot.displayName ?? "a person"}`;
    case "group":
      return `the group${snapshot.name ? ` "${snapshot.name}"` : ""}`;
    default:
      return entityType;
  }
}
