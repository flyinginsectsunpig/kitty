import { expect, test } from "vitest";
import type { MemberDto } from "@kitty/api-client";
import { planForm, stagePlanDraft, takePlanDraft, type Plan } from "../src/index";
import { planActions, planPledged, planSummary, rememberPlanSplit } from "../src/plan-form";
import type { PlanEvent, PlanItem } from "../src/planning";

const plan: Plan = { meId: "alex", version: 1, month: "2026-12", household: true, coordinatorId: "alex",
  currency: "ZAR", missingRates: 0, reminders: false, removedIds: [], items: [], activity: [] };

test("draft is bound to the group and member and can only be opened once", () => {
  const draft = { kind: "bill", title: "Power", amountMinor: 15000, currency: "ZAR" };
  stagePlanDraft("g", draft, "alex");
  expect(takePlanDraft("g", { ...plan, meId: "jo" })).toBeUndefined();
  stagePlanDraft("g", draft, "alex");
  expect(takePlanDraft("another", plan)).toBeUndefined();
  stagePlanDraft("g", draft, "alex");
  expect(takePlanDraft("g", plan)?.action).toBe("bill");
  expect(takePlanDraft("g", plan)).toBeUndefined();
});

test("monthly bills need a valid first date", () => {
  const values = { title: "Power", monthly: "yes", amount: "1200", due: "2026-02-29" };
  expect(planForm({ action: "bill", values }, plan, [], []).error).toBeTruthy();
  const result = planForm({ action: "bill", values: { ...values, due: "2028-02-29" } }, plan, [], []);
  expect(result.error).toBe("");
  expect(result.input).toMatchObject({ monthly: true, amountMinor: 120000, dueOn: "2028-02-29" });
});

test("recording from collected money is distinct from a member reimbursement", () => {
  const form = planForm({ action: "spend", values: { amount: "230" } }, plan, [], []);
  expect(form.input).toMatchObject({ action: "spend", amountMinor: 23000, pooled: true });
});

test("pledges stay separate from saved money and ignore superseded or former members", () => {
  const goal = { id: "g1", kind: "goal", title: "Trip", category: "other", amountMinor: 50000, usedMinor: 10000,
    remainingMinor: 40000, dueOn: null, monthly: false, estimated: false, claimedBy: null, holderId: null, closed: false } as PlanItem;
  const pledge = (id: string, actorId: string, amountMinor: number, reversed = false) => ({ id, itemId: "g1", action: "pledge",
    actorId, amountMinor, date: "2026-12-01", sourceId: null, reversed, note: "", memberId: null }) as PlanEvent;
  const board = { ...plan, items: [goal], removedIds: ["gone"],
    activity: [pledge("a", "alex", 20000), pledge("b", "alex", 5000, true), pledge("c", "gone", 9000)] };
  expect(planPledged(board, goal)).toBe(20000);
  expect(planSummary(goal, board)).toMatch(/saved .* pledged$/);
  expect(planActions(board, goal)).toContain("pledge");
  expect(planForm({ action: "pledge", item: goal, values: { amount: "150" } }, board, [], []).input)
    .toMatchObject({ action: "pledge", itemId: "g1", amountMinor: 15000 });
});

test("a remembered split is only an explicit choice for current members", () => {
  const members = [{ id: "alex", userId: "u1", displayName: "Alex" }, { id: "jo", userId: "u2", displayName: "Jo" }] as unknown as MemberDto[];
  const pay = (values: Record<string, string>, me = "alex") => planForm({ action: "pay", values }, { ...plan, meId: me }, members, []);
  rememberPlanSplit("alex", { alex: 3, gone: 2 });
  expect(pay({ amount: "100", mode: "last" }).error).toBeTruthy();
  rememberPlanSplit("alex", { alex: 3, jo: 2 });
  expect(pay({ amount: "100" }).input.weights).toBeUndefined();
  const last = pay({ amount: "100", mode: "last" });
  expect(last.error).toBe("");
  expect(last.input.weights).toEqual({ alex: 3, jo: 2 });
  expect(pay({ amount: "100", mode: "last" }, "jo").error).toBeTruthy();
});
