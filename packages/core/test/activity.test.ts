import { expect, test } from "vitest";
import { activityLine, activityText, loadActivity, type ActivityEntry, type ActivityPeople } from "../src/activity";

const members = [
  { id: "m-zee", displayName: "Zee", userId: "user-zee" },
  { id: "m-sam", displayName: "Sam", userId: "user-sam" },
  { id: "m-lerato", displayName: "Lerato", userId: "user-lerato" },
  { id: "m-gran", displayName: "Gran", userId: null },
];
const as = (meUserId: string | null): ActivityPeople => ({ meUserId, members });
const NOBODY = as(null); // everyone is named

const entry = (entityType: string, action: string, snapshots: { before?: unknown; after?: unknown } = {}, over: Partial<ActivityEntry> = {}): ActivityEntry => ({
  actorDisplayName: "Zee",
  actorUserId: "user-zee",
  entityType,
  action,
  before: null,
  after: null,
  ...snapshots,
  ...over,
});
/** The sentence, with the amount's no-break spaces as plain ones; null when it isn't shown. */
const text = (e: ActivityEntry, people = NOBODY) => {
  const line = activityLine(e, people);
  return line && activityText(line).replace(/\s/g, " ");
};

const petrol = { description: "Petrol", amountMinor: 60000, currency: "ZAR" };
const rent = { description: "Rent", amountMinor: 1200000, currency: "ZAR" };
const payment = (fromMemberId: string, toMemberId: string, amountMinor = 51000) => ({ fromMemberId, toMemberId, amountMinor, currency: "ZAR" });

test("expenses: added, changed, deleted", () => {
  expect(text(entry("expense", "created", { after: petrol }), as("user-zee"))).toBe("You added Petrol, R 600,00");
  expect(text(entry("expense", "created", { after: petrol }), as("user-sam"))).toBe("Zee added Petrol, R 600,00");
  expect(text(entry("expense", "updated", { before: { ...petrol, description: "Fuel" }, after: petrol }))).toBe("Zee changed Petrol, R 600,00");
  expect(text(entry("expense", "deleted", { before: petrol }))).toBe("Zee deleted Petrol, R 600,00");
});

test("an expense a repeat added has nobody's name on it", () => {
  const line = activityLine(entry("expense", "created", { after: { ...rent, recurringScheduleId: "s1" } }), as("user-zee"))!;
  expect(activityText(line).replace(/\s/g, " ")).toBe("Rent, R 12 000,00, was added automatically");
  expect(line).toMatchObject({ who: null, icon: "repeat" });
});

test("a payment says who paid whom", () => {
  expect(text(entry("settlement", "created", { after: payment("m-zee", "m-sam") }), as("user-zee"))).toBe("You paid Sam R 510,00");
  expect(text(entry("settlement", "created", { after: payment("m-lerato", "m-zee", 79000) }, { actorUserId: "user-lerato" }), as("user-zee"))).toBe("Lerato paid you R 790,00");
});

test("a payment somebody else recorded says who", () => {
  const e = entry("settlement", "created", { after: payment("m-lerato", "m-sam", 79000) });
  expect(text(e, as("user-zee"))).toBe("Lerato paid Sam R 790,00 (recorded by you)");
  expect(text(e, as("user-sam"))).toBe("Lerato paid you R 790,00 (recorded by Zee)");
  // By either of the two people: nothing added.
  expect(text(entry("settlement", "created", { after: payment("m-gran", "m-zee") }), as("user-sam"))).toBe("Gran paid Zee R 510,00");
});

test("a deleted payment says which", () => {
  expect(text(entry("settlement", "deleted", { before: payment("m-sam", "m-lerato") }))).toBe("Zee deleted a payment: Sam paid Lerato R 510,00");
  expect(text(entry("settlement", "deleted", { before: payment("m-zee", "m-sam") }), as("user-zee"))).toBe("You deleted a payment: you paid Sam R 510,00");
});

test("a payment whose people can't be found still says how much", () => {
  expect(text(entry("settlement", "created", { after: payment("m-zee", "gone") }))).toBe("Zee recorded a payment, R 510,00");
  expect(text(entry("settlement", "deleted", { before: payment("gone", "m-zee") }))).toBe("Zee deleted a payment, R 510,00");
});

test("a currency Kitty doesn't know drops the amount, not the line", () => {
  expect(text(entry("expense", "created", { after: { ...petrol, currency: "XXX" } }))).toBe("Zee added Petrol");
  expect(text(entry("settlement", "created", { after: { ...payment("m-zee", "m-sam"), currency: "XXX" } }))).toBe("Zee paid Sam");
  expect(text(entry("settlement", "created", { after: { ...payment("m-zee", "gone"), currency: "XXX" } }))).toBe("Zee recorded a payment");
});

test("joining, as a new member or by taking over a name", () => {
  const joined = entry("member", "created", { after: { displayName: "Zee", userId: "user-zee" } });
  const claimed = entry("member", "updated", { before: { displayName: "Friend", userId: null }, after: { displayName: "Friend", userId: "user-zee" } });
  for (const e of [joined, claimed]) {
    expect(text(e, as("user-zee"))).toBe("You joined the group");
    expect(text(e, as("user-sam"))).toBe("Zee joined the group");
  }
});

test("people: added, renamed, other details", () => {
  const gran = { displayName: "Gran", userId: null, paymentDetails: null };
  expect(text(entry("member", "created", { after: gran }), as("user-zee"))).toBe("You added Gran");
  expect(text(entry("member", "updated", { before: gran, after: { ...gran, displayName: "Granny" } }))).toBe("Zee renamed Gran to Granny");
  expect(text(entry("member", "updated", { before: gran, after: { ...gran, paymentDetails: "FNB 1" } }))).toBe("Zee changed Gran's details");
});

test("my own name and details", () => {
  const before = { displayName: "Z", userId: "user-zee", paymentDetails: null };
  const renamed = entry("member", "updated", { before, after: { ...before, displayName: "Zee" } });
  expect(text(renamed, as("user-zee"))).toBe("You changed your name to Zee");
  expect(text(renamed, as("user-sam"))).toBe("Z changed their name to Zee"); // the name they had then
  const details = entry("member", "updated", { before, after: { ...before, paymentDetails: "FNB 1" } });
  expect(text(details, as("user-zee"))).toBe("You updated your details");
  expect(text(details, as("user-sam"))).toBe("Zee updated their details");
});

test("repeating expenses: set up, changed, stopped", () => {
  expect(text(entry("recurring", "created", { after: rent }))).toBe("Zee set up the repeating expense Rent, R 12 000,00");
  expect(text(entry("recurring", "updated", { before: rent, after: rent }))).toBe("Zee changed the repeating expense Rent, R 12 000,00");
  expect(text(entry("recurring", "deleted", { before: rent }))).toBe("Zee stopped the repeating expense Rent, R 12 000,00");
});

test("the group: a new colour is said, and a rename that came with one is still a rename", () => {
  const sipho = { actorDisplayName: "Sipho", actorUserId: "user-sipho" };
  expect(text(entry("group", "updated", { before: { colour: "teal" }, after: { colour: "pink" } }, sipho))).toBe("Sipho changed the group's colour");
  expect(text(entry("group", "updated", { before: { colour: "teal" }, after: { colour: "pink" } }), as("user-zee"))).toBe("You changed the group's colour");
  expect(text(entry("group", "updated", { before: { name: "Flat", colour: "teal" }, after: { name: "Cape Town", colour: "pink" } }, sipho))).toBe(
    "Sipho renamed the group to Cape Town",
  );
});

test("the group: started, renamed", () => {
  expect(text(entry("group", "created", { after: { name: "Flat", baseCurrency: "ZAR" } }), as("user-zee"))).toBe("You started the group");
  expect(text(entry("group", "updated", { before: { name: "Flt" }, after: { name: "Flat" } }), as("user-zee"))).toBe("You renamed the group to Flat");
});

test("an invite link", () => expect(text(entry("invite", "created", { after: { memberId: null } }))).toBe("Zee made an invite link"));

test("a bill at the table: started and cancelled; its other steps aren't shown", () => {
  expect(text(entry("table_session", "created", { after: { title: "Dinner", currency: "ZAR" } }))).toBe("Zee started splitting a bill: Dinner");
  expect(text(entry("table_session", "updated", { before: { status: "open" }, after: { status: "cancelled" } }))).toBe("Zee cancelled a bill being split");
  for (const after of [{ status: "locked" }, { status: "open" }, { status: "confirmed", expenseId: "e1" }, { guest: "g1", mappedTo: "m-sam" }, { items: 3 }, null])
    expect(activityLine(entry("table_session", "updated", { after }), NOBODY)).toBeNull();
});

test("Who pays?: who, spun by whom, and what the chances were", () => {
  const spin = (mode: string, tickets: [number, number]) => ({
    id: "s1",
    mode,
    entries: [{ memberId: "m-lerato", displayName: "Lerato", tickets: tickets[0], chance: 0 }, { memberId: "m-sam", displayName: "Sam", tickets: tickets[1], chance: 0 }],
    winnerMemberId: "m-lerato",
    winnerDisplayName: "Lerato",
    spunByMemberId: "m-sam",
    spunByDisplayName: "Sam",
    createdAt: "2026-11-30T18:00:00Z",
  });
  const weighted = entry("spin", "created", { after: spin("weighted", [10, 1]) }, { actorUserId: "user-sam", actorDisplayName: "Samuel" });
  expect(text(weighted)).toBe("Who pays? Lerato pays. Spun by Sam");
  expect(activityLine(weighted, NOBODY)).toMatchObject({ who: "Sam", icon: "spin", detail: "Lerato 10 tickets (91%) · Sam 1 ticket (9%)" });
  expect(activityLine(entry("spin", "created", { after: spin("equal", [1, 1]) }), NOBODY)!.detail).toBe("In it: Lerato, Sam");
});

test("people go by their name in the group; someone who isn't in it any more by their account's", () => {
  expect(text(entry("expense", "created", { after: petrol }, { actorDisplayName: "Zakhir M" }))).toBe("Zee added Petrol, R 600,00");
  expect(text(entry("expense", "created", { after: petrol }, { actorUserId: "user-gone", actorDisplayName: "Pat" }))).toBe("Pat added Petrol, R 600,00");
});

test("what stands out, and the small icon", () => {
  const strong = (e: ActivityEntry) => activityLine(e, NOBODY)!.parts.filter((p) => p.strong).map((p) => p.text.replace(/\s/g, " "));
  expect(strong(entry("expense", "created", { after: petrol }))).toEqual(["Petrol"]);
  expect(strong(entry("settlement", "created", { after: payment("m-zee", "m-sam") }))).toEqual(["R 510,00"]);
  const icon = (type: string, action: string, snapshot: unknown) => activityLine(entry(type, action, { before: snapshot, after: action === "deleted" ? null : snapshot }), NOBODY)!.icon;
  expect([icon("expense", "created", petrol), icon("expense", "updated", petrol), icon("expense", "deleted", petrol)]).toEqual(["added", "changed", "deleted"]);
  expect(icon("settlement", "created", payment("m-zee", "m-sam"))).toBe("payment");
  expect(icon("settlement", "deleted", payment("m-zee", "m-sam"))).toBe("deleted");
  expect([icon("member", "created", { displayName: "Gran" }), icon("recurring", "created", rent), icon("group", "created", { name: "Flat" })]).toEqual(["person", "repeat", "group"]);
  expect([icon("invite", "created", {}), icon("table_session", "created", { title: "Dinner" })]).toEqual(["link", "bill"]);
});

test("anything Kitty doesn't know yet still gets a sentence", () => {
  expect(text(entry("expense", "updated"))).toBe("Zee updated expense");
  expect(text(entry("photo_album", "created", { after: { title: "Beach" } }))).toBe("Zee created photo album");
  expect(text(entry("member", "deleted", { before: { displayName: "Gran" } }))).toBe("Zee deleted Gran");
  expect(text(entry("spin", "created"))).toBe("Zee created spin");
});

// A bill's steps in between aren't shown, so one long dinner must not push everything else off the page.
const step = (i: number) => ({ ...entry("table_session", "updated", { after: { status: "open" } }), id: `id${i}`, at: `t${i}` });
const added = (i: number) => ({ ...entry("expense", "created", { after: petrol }), id: `id${i}`, at: `t${i}` });

test("activity reads further back when most of it isn't shown", async () => {
  const feed = [...Array.from({ length: 150 }, (_, i) => step(i)), added(150)];
  const asked: (string | undefined)[] = [];
  const get = async (before?: string) => {
    asked.push(before);
    const from = before ? feed.findIndex((e) => e.at === before) + 1 : 0;
    return { data: feed.slice(from, from + 100), response: "first" };
  };
  const result = await loadActivity(get, NOBODY);
  expect(result.data).toHaveLength(151);
  expect(asked).toEqual([undefined, "t98"]); // from just before the last time seen; the second page wasn't full: that was the last
});

test("activity at the very same moment isn't skipped where one page ends and the next starts", async () => {
  // 98 to 102 happened at once; the ledger only gives what's strictly older than `before`.
  const feed = Array.from({ length: 120 }, (_, i) => ({ ...(i < 98 ? step(i) : added(i)), at: String(1000 - (i >= 98 && i <= 102 ? 98 : i)) }));
  const get = async (before?: string) => ({ data: feed.filter((e) => before === undefined || Number(e.at) < Number(before)).slice(0, 100) });
  const { data } = await loadActivity(get, NOBODY);
  expect(data!.map((e) => e.id)).toEqual(feed.map((e) => e.id)); // all of them, once, in order
});

test("activity stops at one page when that's plenty, and after five in any case", async () => {
  let asked = 0;
  await loadActivity(async () => (asked++, { data: Array.from({ length: 100 }, (_, i) => added(i)) }), NOBODY);
  expect(asked).toBe(1);
  asked = 0;
  await loadActivity(async () => (asked++, { data: Array.from({ length: 100 }, (_, i) => step(i)) }), NOBODY);
  expect(asked).toBe(5);
});

test("a failed first page is the failure; a failed later one leaves what there is", async () => {
  expect(await loadActivity(async () => ({ error: "gone" }) as { data?: ReturnType<typeof step>[]; error?: string }, NOBODY)).toEqual({ error: "gone" });
  const pages: { data?: ReturnType<typeof step>[]; error?: string }[] = [{ data: Array.from({ length: 100 }, (_, i) => step(i)) }, { error: "down" }];
  const result = await loadActivity(async () => pages.shift()!, NOBODY);
  expect(result.error).toBeUndefined();
  expect(result.data).toHaveLength(100);
});
