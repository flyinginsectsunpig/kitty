import type { SpinDto } from "@kitty/api-client";
import { formatMoney, isSupported } from "@kitty/money";
import { spinDetail } from "./roulette";

/** The fields of a ledger activity entry the sentence needs. */
export type ActivityEntry = {
  actorDisplayName: string;
  actorUserId: string;
  entityType: string;
  action: string;
  before: unknown;
  after: unknown;
};

/** Who's reading (null when unknown: everyone is named) and the group's members, for names. */
export type ActivityPeople = { meUserId: string | null; members: readonly { id: string; displayName: string; userId: string | null }[] };

export type ActivityIcon = "added" | "changed" | "deleted" | "payment" | "person" | "repeat" | "group" | "spin" | "link" | "bill";
type Part = { text: string; strong?: true };
export type ActivityLine = {
  parts: Part[];
  /** A quieter second line. */
  detail: string | null;
  icon: ActivityIcon;
  /** Whose face goes with it: the person who did it, or null when nobody did. */
  who: string | null;
};

/** The parts of an audit snapshot the sentences use. */
type Snapshot = {
  description?: string;
  displayName?: string;
  name?: string;
  /** A group's colour, when its change touched it. */
  colour?: string;
  title?: string;
  status?: string;
  amountMinor?: number;
  currency?: string;
  fromMemberId?: string;
  toMemberId?: string;
  /** Set on an expense a repeating schedule added. */
  recurringScheduleId?: string;
  /** A member's account, if they have one. */
  userId?: string | null;
};

const ENOUGH = 50; // lines to show
const PAGE = 100; // the most the ledger sends at once
const PAGES = 5;

/**
 * The newest activity, reading further back while there are few lines to show: a long bill at the table leaves a hundred
 * steps that aren't. `get` asks for a full page (limit 100) strictly older than `before`. Entries made at the same moment
 * may be split over two pages, so the next page starts from the time before the last one, and what's already there is
 * left out.
 */
export async function loadActivity<A extends ActivityEntry & { id: string; at: string }, R extends { data?: A[] }>(get: (before?: string) => Promise<R>, people: ActivityPeople): Promise<R> {
  const first = await get();
  if (!first.data) return first;
  let all = first.data;
  let full = all.length === PAGE;
  for (let page = 2; full && page <= PAGES && all.filter((a) => activityLine(a, people)).length < ENOUGH; page++) {
    const last = all.at(-1)!.at;
    const { data } = await get(all.findLast((a) => a.at !== last)?.at ?? last);
    if (!data) break; // what there is will do
    const known = new Set(all.map((a) => a.id));
    all = [...all, ...data.filter((a) => !known.has(a.id))];
    full = data.length === PAGE;
  }
  return { ...first, data: all };
}

export const activityText = (line: ActivityLine) => line.parts.map((p) => p.text).join("");

/** One line of the activity feed in everyday English: "You added Petrol, R 600,00". Null: not worth showing. */
export function activityLine(a: ActivityEntry, people: ActivityPeople): ActivityLine | null {
  const before = a.before as Snapshot | null;
  const now = (a.after ?? a.before) as Snapshot | null;
  const who = people.members.find((m) => m.userId === a.actorUserId)?.displayName ?? a.actorDisplayName;
  const byMe = a.actorUserId === people.meUserId;
  const actor = byMe ? "You" : who;
  const line = (icon: ActivityIcon, ...parts: (string | Part)[]): ActivityLine => ({
    parts: parts.map((p) => (typeof p === "string" ? { text: p } : p)).filter((p) => p.text !== ""),
    detail: null,
    icon,
    who,
  });
  const unknown = () => line("changed", `${actor} ${a.action} ${now?.displayName ?? a.entityType.replace(/_/g, " ")}`);

  const { created, updated, deleted } = { created: a.action === "created", updated: a.action === "updated", deleted: a.action === "deleted" };
  // A bill's steps in between (items, charges, locking, guests) say nothing to a reader; the finished bill is an expense.
  if (a.entityType === "table_session" && updated) return now?.status === "cancelled" ? line("bill", `${actor} cancelled a bill being split`) : null;
  if (!now || !(created || updated || deleted)) return unknown();

  const money = typeof now.amountMinor === "number" && now.currency && isSupported(now.currency) ? formatMoney(now.amountMinor, now.currency) : "";
  const what: Part = { text: now.description ?? "", strong: true };
  const comma = money && `, ${money}`;

  switch (a.entityType) {
    case "expense":
      if (created && now.recurringScheduleId) return { ...line("repeat", what, `${comma}, was added automatically`), who: null };
      if (created) return line("added", `${actor} added `, what, comma);
      return updated ? line("changed", `${actor} changed `, what, comma) : line("deleted", `${actor} deleted `, what, comma);

    case "recurring":
      return line("repeat", `${actor} ${created ? "set up" : updated ? "changed" : "stopped"} the repeating expense `, what, comma);

    case "settlement": {
      if (updated) return unknown();
      const from = people.members.find((m) => m.id === now.fromMemberId);
      const to = people.members.find((m) => m.id === now.toMemberId);
      const icon = created ? "payment" : "deleted";
      if (!from || !to) return line(icon, `${actor} ${created ? "recorded" : "deleted"} a payment`, comma);
      const isMe = (m: { userId: string | null }) => m.userId !== null && m.userId === people.meUserId;
      const you = created ? "You" : "you"; // "You deleted a payment: you paid Sam"
      const paid: (string | Part)[] = [`${isMe(from) ? you : from.displayName} paid ${isMe(to) ? "you" : to.displayName}${money && " "}`, { text: money, strong: true }];
      if (deleted) return line(icon, `${actor} deleted a payment: `, ...paid);
      const theirs = from.userId === a.actorUserId || to.userId === a.actorUserId;
      return line(icon, ...paid, theirs ? "" : ` (recorded by ${byMe ? "you" : who})`);
    }

    case "member": {
      const name: Part = { text: now.displayName ?? "a person", strong: true };
      const own = now.userId != null && now.userId === a.actorUserId;
      // Joining is either a new member for yourself, or taking over a name through an invite (no account → yours).
      if (own && (created || (updated && !before?.userId))) return line("person", `${actor} joined the group`);
      if (created) return line("person", `${actor} added `, name);
      if (deleted) return unknown();
      const renamed = before?.displayName !== undefined && before.displayName !== now.displayName;
      if (own && renamed) return line("person", `${byMe ? "You changed your" : `${before.displayName} changed their`} name to `, name);
      if (own) return line("person", `${actor} updated ${byMe ? "your" : "their"} details`);
      return renamed ? line("person", `${actor} renamed ${before.displayName} to `, name) : line("person", `${actor} changed ${name.text}'s details`);
    }

    case "group":
      if (created) return line("group", `${actor} started the group`);
      if (updated && now.name) return line("group", `${actor} renamed the group to `, { text: now.name, strong: true });
      return updated && now.colour ? line("group", `${actor} changed the group's colour`) : unknown();

    case "invite":
      return created ? line("link", `${actor} made an invite link`) : unknown();

    case "table_session":
      return created ? line("bill", `${actor} started splitting a bill`, now.title ? ": " : "", { text: now.title ?? "", strong: true }) : unknown();

    case "spin": {
      const spin = now as unknown as SpinDto;
      return { ...line("spin", "Who pays? ", { text: `${spin.winnerDisplayName} pays.`, strong: true }, ` Spun by ${spin.spunByDisplayName}`), detail: spinDetail(spin) };
    }

    default:
      return unknown();
  }
}
