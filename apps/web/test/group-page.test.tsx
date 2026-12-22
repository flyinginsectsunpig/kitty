import type { BalancesDto, ExpenseDto, RecurringDto, ActiveTableDto } from "@kitty/api-client";
import { standing } from "@kitty/core";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { ExpenseList } from "@/components/group/ExpenseList";
import { AnswerMiddle } from "@/components/group/GroupScene";
import { SceneContext } from "@/components/group/scene-context";
import { activeTab, TabLinks } from "@/components/group/Tabs";
import type { SceneData } from "@/lib/scene";

vi.mock("@/app/groups/[id]/actions", () => ({ moreExpenses: vi.fn() }));
vi.mock("@/components/PlainEntry", () => ({ PlainEntry: () => null }));
vi.mock("@/auth/sign-out", () => ({ signOutEverywhere: vi.fn() }));

const names: Record<string, string> = { me: "Thandi", sam: "Sam", sip: "Sipho" };
const nameOf = (id: string) => names[id] ?? "Someone";
const words = (markup: string) => markup.replace(/<[^>]*>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").trim();
const net = (currency: string, mine: number, transfers: { from: string; to: string; amountMinor: number }[] = []) => ({
  currency,
  members: [{ memberId: "me", netMinor: mine }, { memberId: "sam", netMinor: -mine }],
  transfers: transfers.map((t) => ({ fromMemberId: t.from, toMemberId: t.to, amountMinor: t.amountMinor })),
});
const balances = (...currencies: ReturnType<typeof net>[]) => ({ currencies, converted: null }) as unknown as BalancesDto;
const middle = (b: BalancesDto, hasExpenses = true) =>
  words(renderToStaticMarkup(<AnswerMiddle groupId="g1" standing={standing({ balances: b, baseCurrency: "ZAR", meId: "me", nameOf, hasExpenses })} />));

const tabLinks = (markup: string) =>
  [...markup.matchAll(/<a\b([^>]*)>(.*?)<\/a>/g)].map((m) => ({ href: /href="([^"]*)"/.exec(m[1]!)?.[1], label: m[2], current: m[1]!.includes('aria-current="page"') }));

test("the tabs are links to the five addresses and mark the current one", () => {
  expect(tabLinks(renderToStaticMarkup(<TabLinks groupId="g1" active="/settle" />))).toEqual([
    { href: "/groups/g1", label: "Expenses", current: false },
    { href: "/groups/g1/planning", label: "Plans", current: false },
    { href: "/groups/g1/settle", label: "Settle up", current: true },
    { href: "/groups/g1/members", label: "People", current: false },
    { href: "/groups/g1/activity", label: "Activity", current: false },
  ]);
});

test("a household's Plans tab comes first; a casual group, or a kind this app doesn't know, keeps Expenses first", () => {
  const order = (kind?: string) => tabLinks(renderToStaticMarkup(<TabLinks groupId="g1" active="/planning" kind={kind} />)).map((l) => l.label);
  expect(order("household")).toEqual(["Plans", "Expenses", "Settle up", "People", "Activity"]);
  for (const kind of ["casual", "personal", undefined]) expect(order(kind)).toEqual(["Expenses", "Plans", "Settle up", "People", "Activity"]);
  expect(tabLinks(renderToStaticMarkup(<TabLinks groupId="g1" active="/planning" kind="household" />)).filter((l) => l.current)).toEqual([
    { href: "/groups/g1/planning", label: "Plans", current: true },
  ]);
});

test("the tabs are one labelled navigation that wraps rather than cutting a tab off", () => {
  const markup = renderToStaticMarkup(<TabLinks groupId="g1" active="" />);
  expect(markup).toMatch(/^<nav aria-label="This group" class="[^"]*\bflex-wrap\b/);
  expect(markup).not.toMatch(/overflow-hidden|truncate/);
});

test("a form or a repeating expense is still under Expenses, and a plan or the old board under Plans", () => {
  expect(activeTab("/groups/g1", "g1")).toBe("");
  expect(activeTab("/groups/g1/expenses/new", "g1")).toBe("");
  expect(activeTab("/groups/g1/recurring/s1", "g1")).toBe("");
  expect(activeTab("/groups/g1/members", "g1")).toBe("/members");
  expect(activeTab("/groups/g1/activity", "g1")).toBe("/activity");
  expect(activeTab("/groups/g1/planning", "g1")).toBe("/planning");
});

test("the middle follows where you stand", () => {
  const owe = middle(balances(net("ZAR", -16000, [{ from: "me", to: "sam", amountMinor: 16000 }])));
  expect(owe).toContain("You owe Sam R 160,00 Settle up");
  const owed = middle(balances(net("ZAR", 16000, [{ from: "sam", to: "me", amountMinor: 16000 }])));
  expect(owed).toContain("You're owed R 160,00");
  expect(owed).toContain("Settle up");
  const mixed = middle(balances(net("ZAR", -16000), net("EUR", 2000)));
  expect(mixed).toContain("You owe R 160,00");
  expect(mixed).toContain("You're owed");
  expect(mixed).toMatch(/€\s?20,00/);
  expect(mixed).toContain("Settle up");
  const square = middle(balances({ currency: "ZAR", members: [{ memberId: "me", netMinor: 0 }, { memberId: "sam", netMinor: 5 }, { memberId: "sip", netMinor: -5 }], transfers: [] }));
  expect(square).toBe("You're square");
  expect(middle(balances(net("ZAR", 0)))).toBe("Everyone's square");
  const nothing = middle(balances(), false);
  expect(nothing).toContain("Nothing to split yet");
  expect(nothing).toContain("Add the first expense");
  expect(nothing).not.toContain("Settle up");
});

test("Settle up and Add the first expense are links", () => {
  const owe = renderToStaticMarkup(<AnswerMiddle groupId="g1" standing={standing({ balances: balances(net("ZAR", -100)), baseCurrency: "ZAR", meId: "me", nameOf, hasExpenses: true })} />);
  expect(owe).toMatch(/<a [^>]*href="\/groups\/g1\/settle"[^>]*>Settle up<\/a>/);
  const empty = renderToStaticMarkup(<AnswerMiddle groupId="g1" standing={standing({ balances: balances(), baseCurrency: "ZAR", meId: "me", nameOf, hasExpenses: false })} />);
  expect(empty).toMatch(/<a [^>]*href="\/groups\/g1\/expenses\/new"[^>]*>Add the first expense<\/a>/);
});

const exp = (id: string, on: string, over: Partial<ExpenseDto> = {}) =>
  ({ id, description: id, category: "food", currency: "ZAR", amountMinor: 32000, occurredOn: on, payers: [{ memberId: "sam" }], shares: [{ memberId: "me", amountMinor: 16000 }, { memberId: "sam", amountMinor: 16000 }], convertedAmountMinor: null, ...over }) as unknown as ExpenseDto;
const scene = { data: {} as SceneData, point: () => {}, table: () => {}, look: () => {}, say: () => {}, hold: () => {}, release: () => {} };
const list = (items: ExpenseDto[], more: Partial<Parameters<typeof ExpenseList>[0]> = {}) =>
  renderToStaticMarkup(
    <SceneContext.Provider value={scene}><ExpenseList groupId="g1" meId="me" baseCurrency="ZAR" today="2026-12-15" names={names} items={items} nextCursor={null} tables={[]} recurring={[]} by={null} {...more} /></SceneContext.Provider>,
  );

test("expenses come under Today, Yesterday and dates, with who paid and your share", () => {
  const text = words(
    list([
      exp("Lunch", "2026-12-15"),
      exp("Fuel", "2026-12-14", { shares: [{ memberId: "sam", amountMinor: 32000 }] as ExpenseDto["shares"] }),
      exp("Hotel", "2026-12-01", { currency: "EUR", amountMinor: 4000, convertedAmountMinor: 76795 }),
    ]),
  );
  expect(text).toMatch(/Today.*Lunch.*Sam paid.*R\s?320,00.*Your share R\s?160,00/);
  expect(text).toMatch(/Yesterday.*Fuel.*Not involved/);
  expect(text).toMatch(/1 Dec.*Hotel.*€\s?40,00.*R\s?767,95/);
  expect(list([exp("Lunch", "2026-12-15")])).toContain('href="/groups/g1/expenses/Lunch/edit"');
});

test("bills being split link to the host's page or the friend's, and Repeating comes last", () => {
  const tables = [
    { id: "t1", title: "Dinner", status: "open", hostedByMe: true },
    { id: "t2", title: "Drinks", status: "locked", hostedByMe: false },
  ] as ActiveTableDto[];
  const recurring = [{ id: "r1", description: "Rent", currency: "ZAR", amountMinor: 500000, frequency: "monthly", startsOn: "2026-12-01", nextDueOn: "2027-01-01" }] as unknown as RecurringDto[];
  const markup = list([exp("Lunch", "2026-12-15")], { tables, recurring });
  expect(markup).toContain('href="/groups/g1/table/t1"');
  expect(markup).toContain('href="/t/t2?g=g1"');
  expect(markup).toContain('href="/groups/g1/recurring/r1"');
  expect(markup.indexOf("Repeating")).toBeGreaterThan(markup.indexOf("Lunch"));
});

test("older expenses is a link to its own address", () => {
  const markup = list([exp("Lunch", "2026-12-15")], { nextCursor: "a b" });
  expect(markup).toMatch(/<a [^>]*href="\/groups\/g1\?cursor=a%20b"[^>]*>Older expenses<\/a>/);
  expect(list([exp("Lunch", "2026-12-15")], { nextCursor: "c", by: { id: "sam", name: "Sam" } })).toContain("by=sam&amp;cursor=c");
});

test("what one person paid says so, and can be cleared", () => {
  const markup = list([exp("Lunch", "2026-12-15")], { by: { id: "sam", name: "Sam" } });
  expect(markup).toContain("What Sam paid");
  expect(markup).toMatch(/<a [^>]*href="\/groups\/g1"[^>]*>Show everything<\/a>/);
  expect(list([], { by: { id: "sam", name: "Sam" } })).toContain("Sam hasn&#x27;t paid for anything yet.");
});
