import { editExpenseForm, newExpenseForm, recurringForm } from "@kitty/core";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { ExpenseForm, ItemizedExpense } from "@/components/ExpenseForm";
import { SceneContext, type Scene } from "@/components/group/scene-context";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/app/groups/[id]/actions", () => ({ saveExpense: vi.fn(), saveRecurring: vi.fn(), deleteExpense: vi.fn(), changeRecurring: vi.fn() }));

const scene = { table: vi.fn(), hold: vi.fn(), release: vi.fn(), say: vi.fn(), point: vi.fn(), look: vi.fn() } as unknown as Scene;
const ids = ["me", "sam", "sip", "meg"];
const members = ids.map((id) => ({ id, displayName: id === "me" ? "Thandi" : { sam: "Sam", sip: "Sipho", meg: "Megan" }[id]! }));
const blank = newExpenseForm({ id: "e1", today: "2026-12-15", currency: "ZAR", meId: "me", memberIds: ids });
const fetchRate = vi.fn();
const words = (markup: string) => markup.replace(/<[^>]*>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").trim();
const draw = (props: Partial<Parameters<typeof ExpenseForm>[0]> = {}) =>
  renderToStaticMarkup(
    <SceneContext.Provider value={scene}>
      <ExpenseForm kind="new" groupId="g1" meId="me" members={members} initial={blank} today="2026-12-15" groupCurrency="ZAR" fetchRate={fetchRate} {...props} />
    </SceneContext.Provider>,
  );
const saved = (over: object) => ({
  id: "e2", version: 3, description: "Groceries", category: "groceries", currency: "ZAR", amountMinor: 64000, occurredOn: "2026-12-14",
  payers: [{ memberId: "sam", amountMinor: 64000 }], fxRate: null, fxRateDate: null, fxRateSource: null,
  split: { method: "equal" as const, participants: ids.map((memberId) => ({ memberId, value: null })) }, ...over,
});

test("the amount comes first, then what it was for, then who paid", () => {
  const markup = draw();
  expect(markup.indexOf('aria-label="Amount"')).toBeLessThan(markup.indexOf("What was it for?"));
  expect(markup.indexOf("What was it for?")).toBeLessThan(markup.indexOf("Paid by"));
  const payers = markup.slice(markup.indexOf('role="radiogroup"'), markup.indexOf("Split equally"));
  expect(words(payers)).toMatch(/T You S Sam S Sipho M Megan/);
});

test("every member is listed under who's in, each with a tick", () => {
  const markup = draw();
  expect(markup).toContain(`aria-label="Who&#x27;s in"`);
  for (const name of ["You", "Sam", "Sipho", "Megan"]) expect(markup).toContain(`role="checkbox" aria-checked="true" aria-label="${name}"`);
});

test("a saved amount opens as 640,00 and yen as 1000", () => {
  expect(draw({ kind: "edit", initial: editExpenseForm(saved({}), ids, "me"), saved: saved({}) })).toContain('value="640,00"');
  const yen = saved({ currency: "JPY", amountMinor: 1000 });
  expect(draw({ kind: "edit", groupCurrency: "JPY", initial: editExpenseForm(yen, ids, "me"), saved: yen })).toContain('value="1000"');
});

test("a saved exact expense opens with its shares typed", () => {
  const exact = saved({ split: { method: "exact", participants: [{ memberId: "me", value: 40000 }, { memberId: "sam", value: 24000 }] } });
  const markup = draw({ kind: "edit", initial: editExpenseForm(exact, ids, "me"), saved: exact });
  expect(markup).toContain('value="400,00"');
  expect(markup).toContain('value="240,00"');
  expect(words(markup)).toContain("Make it equal again");
  expect(draw()).not.toContain("Make it equal again");
});

test("percent and shares open with minus and plus for shares and boxes for percent", () => {
  const shares = { ...blank, amount: "100,00", method: "shares" as const, participants: blank.participants.map((p) => ({ ...p, value: "1" })) };
  const markup = draw({ initial: shares });
  expect(markup).toContain('aria-label="Fewer shares for Sam"');
  expect(markup).toContain('aria-label="More shares for Sam"');
  const percent = draw({ initial: { ...shares, method: "percent" } });
  expect(percent).toContain('aria-label="Sam percent"');
});

test("EUR in a ZAR group shows the rate, the converted amount and the rate box", () => {
  const markup = draw({ initial: { ...blank, currency: "EUR", amount: "10,00" } });
  expect(markup).toContain('id="fxRate"');
  expect(words(markup)).toContain("Getting the ECB rate…");
  const withRate = draw({ kind: "edit", initial: { ...editExpenseForm(saved({ currency: "EUR", amountMinor: 1000, fxRate: "20" }), ids, "me") }, saved: saved({ currency: "EUR", amountMinor: 1000, fxRate: "20", fxRateDate: "2026-12-14", fxRateSource: "ecb" }) });
  expect(withRate).toMatch(/≈\s*R\s?200,00/);
  expect(draw()).not.toContain('id="fxRate"');
});

test("the problem is the element just before Save", () => {
  const typed = { ...blank, amount: "100,00", description: "x", method: "exact" as const, participants: blank.participants.map((p) => ({ ...p, included: p.memberId === "me" || p.memberId === "sam", value: "30,00" })) };
  const markup = draw({ initial: typed });
  expect(markup).toMatch(/<p role="alert"[^>]*>R\s?40,00 still to split<\/p><button[^>]*disabled[^>]*>Save expense/);
  const over = draw({ initial: { ...typed, participants: typed.participants.map((p) => ({ ...p, value: p.included ? "60,00" : "" })) } });
  expect(over).toMatch(/too much<\/p><button/);
});

test("the payer comes from the form's start, and a draft says what it is", () => {
  const withPayer = draw({ initial: { ...blank, payerId: "sip" } });
  expect(withPayer).toMatch(/aria-checked="true"[^>]*data-payer="sip"|data-payer="sip"[^>]*aria-checked="true"/);
  const markup = draw({ fromDraft: true });
  expect(words(markup)).toContain("Your AI assistant filled this in. Nothing is saved until you press Save.");
  expect(words(markup)).toContain("Check and save");
  expect(words(draw())).not.toContain("AI assistant");
});

test("editing has Delete, repeating has Pause or Resume and Stop repeating, and the two that delete only ask once pressed", () => {
  const edit = words(draw({ kind: "edit", initial: editExpenseForm(saved({}), ids, "me"), saved: saved({}) }));
  expect(edit).toContain("Save changes");
  expect(edit.match(/Delete expense/g)).toHaveLength(1); // the button; "Delete this expense?" and Keep it come only after pressing
  expect(edit).not.toContain("Delete this expense?");
  expect(edit).not.toContain("Keep it");
  expect(words(draw())).not.toContain("Delete expense");
  const schedule = { id: "s1", version: 1, description: "Rent", category: "rent", currency: "ZAR", amountMinor: 100000, frequency: "monthly", nextOn: "2027-01-01", lastAddedOn: "2026-12-01", endsOn: null, paused: false,
    payers: [{ memberId: "me", amountMinor: 100000 }], split: { method: "equal", participants: ids.map((memberId) => ({ memberId, value: null })) } };
  const { form, frequency, endsOn } = recurringForm(schedule as never, ids, "me");
  const repeating = words(draw({ kind: "schedule", initial: form, repeat: { initial: frequency, endsOn, dateLocked: true, required: true }, paused: false }));
  expect(repeating).toContain("Pause");
  expect(repeating.match(/Stop repeating/g)).toHaveLength(1);
  expect(repeating).not.toContain("Keep it");
  expect(repeating).toContain("It has already added expenses, so the start date stays.");
  expect(words(draw({ kind: "schedule", initial: form, repeat: { initial: frequency, endsOn, required: true }, paused: true }))).toContain("Resume");
});

test("a bill split by items can only be deleted, with today's explanation", () => {
  const markup = renderToStaticMarkup(<SceneContext.Provider value={scene}><ItemizedExpense groupId="g1" expenseId="e3" /></SceneContext.Provider>);
  expect(words(markup)).toContain("This bill was split item by item at the table, so it can't be edited here. To change it, delete it and split the bill again.");
  expect(words(markup)).toContain("Delete expense");
  expect(markup).not.toContain("<input");
});
