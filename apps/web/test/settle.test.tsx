import type { BalancesDto } from "@kitty/api-client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { SceneContext, type Scene } from "@/components/group/scene-context";
import { SettleCards, SettleNotice } from "@/components/group/SettleCards";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/app/groups/[id]/actions", () => ({ recordSettlement: vi.fn(), deleteSettlement: vi.fn(), remindMember: vi.fn(), fetchRate: vi.fn() }));

const scene = (hasExpenses: boolean) => ({ data: { hasExpenses }, hold: vi.fn(), release: vi.fn() }) as unknown as Scene;
const names = { me: "Thandi", sam: "Sam", sip: "Sipho", meg: "Megan" };
const t = (from: string, to: string, amountMinor: number) => ({ fromMemberId: from, toMemberId: to, amountMinor });
const balances = (...currencies: { currency: string; transfers: ReturnType<typeof t>[] }[]) =>
  ({ currencies: currencies.map((c) => ({ ...c, members: [] })), converted: null }) as unknown as BalancesDto;
const words = (markup: string) => markup.replace(/<[^>]*>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").trim();
const payment = (n: number) => ({
  payment: { id: `p${n}`, fromMemberId: "sam", toMemberId: "me", amountMinor: 5000, currency: "ZAR" },
  from: "Sam", to: "Thandi", date: "2026-12-01", covers: n === 0 ? [{ description: "Groceries" }] : [],
});
const draw = (over: Partial<Parameters<typeof SettleCards>[0]> = {}, hasExpenses = true) =>
  renderToStaticMarkup(
    <SceneContext.Provider value={scene(hasExpenses)}>
      <SettleCards groupId="g1" meId="me" baseCurrency="ZAR" balances={balances({ currency: "ZAR", transfers: [t("sam", "me", 5000), t("me", "sam", 16000), t("meg", "sip", 3000)] })}
        recent={[]} open={{}} details={{ sam: "PayShap 082 555 0148", sip: null }} names={names} canRemind={{ sam: true, sip: true }} {...over} />
    </SceneContext.Provider>,
  );
const cards = (markup: string) => markup.split('<li id="pay-').slice(1).map((c) => `<li id="pay-${c}`);

test("mine come first and full width, the others after; orange only on mine", () => {
  const list = cards(draw());
  expect(list.map((c) => words(c).split(" Mark")[0])).toEqual(["You pay Sam R 160,00 PayShap 082 555 0148 Copy", expect.stringContaining("Sam pays you"), expect.stringContaining("Megan pays Sipho")]);
  expect(list[0]).toContain("col-span-2");
  expect(list[1]).not.toContain("col-span-2");
  expect(list.map((c) => /class="go[ "]/.test(c))).toEqual([true, false, false]);
});

test("payment details with Copy, or a line saying there are none", () => {
  const markup = draw();
  expect(words(markup)).toContain("PayShap 082 555 0148 Copy");
  expect(words(markup)).toContain("Sipho hasn't added payment details yet.");
  expect(words(cards(markup)[1]!)).not.toContain("payment details"); // Sam pays me: nothing to copy
});

test("what it covers has the ticks, and sends nothing until one is ticked", () => {
  const markup = draw({ open: { "ZAR-me-sam": [{ expenseId: "e1", description: "Groceries", date: "2026-12-01", openMinor: 5000 }] } });
  expect(markup).toContain("What it covers");
  expect(markup).toContain('type="checkbox"');
  expect(markup).not.toContain('name="cover"');
  expect(draw()).not.toContain("What it covers");
});

test("the rate fields only for another currency", () => {
  expect(draw()).not.toContain("paidInGroupCurrency");
  const eur = draw({ balances: balances({ currency: "EUR", transfers: [t("me", "sam", 2000)] }) });
  expect(eur).toContain('name="paidInGroupCurrency"');
  expect(words(eur)).toContain("Pay in ZAR instead");
});

test("Remind once per person, only with an account, only when they owe me", () => {
  const b = balances({ currency: "ZAR", transfers: [t("sip", "me", 5000), t("meg", "me", 2000), t("me", "sam", 1000)] }, { currency: "EUR", transfers: [t("sip", "me", 700)] });
  const markup = words(draw({ balances: b, canRemind: { sip: true, sam: true } }));
  expect(markup.match(/Remind Sipho/g)).toHaveLength(1);
  expect(markup).not.toContain("Remind Megan");
  expect(markup).not.toContain("Remind Sam");
});

test("About ZAR in total only with more than one currency", () => {
  const converted = { currency: "ZAR", members: [{ memberId: "me", netMinor: -50000 }], excludedCount: 0 };
  const two = { ...balances({ currency: "ZAR", transfers: [t("me", "sam", 1000)] }, { currency: "EUR", transfers: [t("me", "sam", 100)] }), converted } as BalancesDto;
  expect(words(draw({ balances: two }))).toContain("About ZAR in total: you owe about R 500,00");
  expect(words(draw({ balances: { ...balances({ currency: "ZAR", transfers: [t("me", "sam", 1000)] }), converted } as BalancesDto }))).not.toContain("About ZAR");
});

test("Paid shows at most 20, each with Delete", () => {
  const markup = draw({ recent: Array.from({ length: 25 }, (_, n) => payment(n)) as never });
  expect(markup.match(/Delete payment/g)).toHaveLength(20);
  expect(words(markup)).toContain("Paid");
  expect(words(markup)).toContain("Sam paid you R 50,00 · 1 Dec · for: Groceries");
  expect(draw()).not.toContain("Delete payment");
  // Delete only asks: the question and its answers come after it is pressed.
  expect(markup).not.toContain("Keep it");
  expect(markup).not.toContain("Its items go back on the list.");
});

test("all square, or nothing to settle yet", () => {
  const none = balances({ currency: "ZAR", transfers: [] });
  expect(words(draw({ balances: none }))).toContain("All square Nobody owes anybody anything.");
  expect(words(draw({ balances: balances() }, false))).toContain("Nothing to settle yet.");
});

test("a payment's card has an address for Task 9", () => {
  expect(draw()).toContain('id="pay-ZAR-me-sam-16000-0"');
});

test("an old tab's messages still show", () => {
  expect(words(renderToStaticMarkup(<SettleNotice settled="1" reminded={undefined} deleted={undefined} />))).toBe("Payment recorded.");
  expect(words(renderToStaticMarkup(<SettleNotice settled={undefined} reminded="1" deleted={undefined} />))).toBe("Reminder sent.");
  expect(words(renderToStaticMarkup(<SettleNotice settled={undefined} reminded={undefined} deleted="1" />))).toBe("Payment deleted.");
});

test("proof controls belong to the participants, not every viewer of the paid list", () => {
  const recent = [payment(0)] as unknown as Parameters<typeof SettleCards>[0]["recent"];
  expect(draw({ recent })).toContain("Proof and acknowledgement");
  expect(draw({ recent, meId: "sip" })).not.toContain("Proof and acknowledgement");
});
