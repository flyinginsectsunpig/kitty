import type { GroupDto } from "@kitty/api-client";
import type { PlanResource, PlanResourceDetail, PlanResourceList } from "@kitty/core";
import { json, type Handler } from "./fake-ledger";

/** A two-person group (Zee is the signed-in user) and the routes every group screen loads. */
export const G = "11111111-1111-4111-8111-111111111111";
export const ME = "22222222-2222-4222-8222-222222222222";
export const SAM = "33333333-3333-4333-8333-333333333333";

export const group: GroupDto = {
  id: G,
  name: "Flat 4B",
  baseCurrency: "ZAR",
  members: [
    { id: ME, displayName: "Zee", userId: "user-me", isPlaceholder: false, paymentDetails: null },
    { id: SAM, displayName: "Sam", userId: "user-sam", isPlaceholder: false, paymentDetails: "FNB 123" },
  ],
  colour: null,
  kind: "casual",
  coordinatorMemberId: null,
};

/** The same two people as a household. */
export const household: GroupDto = { ...group, kind: "household" };

export const groupRoutes = (extra: Record<string, Handler> = {}, of: GroupDto = group): Record<string, Handler> => ({
  [`GET /groups/${G}`]: () => json(200, of),
  "GET /me": () => json(200, { id: "user-me", displayName: "Zee", email: null }),
  ...extra,
});

/** A budget of the group as the typed plan routes show it: monthly from `dueOn` unless given an end. */
export const budget = (id: string, title: string, dueOn: string, more: Partial<PlanResource> = {}): PlanResource => ({
  id,
  kind: "budget",
  title,
  category: "groceries",
  targetMinor: 300000,
  usedMinor: 0,
  remainingMinor: 300000,
  dueOn,
  monthly: false,
  estimated: false,
  claimedBy: null,
  holderId: null,
  closed: false,
  custody: null,
  pledgedMinor: 0,
  askPerMemberMinor: null,
  askLeftMinor: null,
  budgetPeriod: "monthly",
  budgetEndsOn: null,
  ...more,
});

/** GET /groups/{G}/plans for one month. */
export const planList = (month: string, plans: PlanResource[]): PlanResourceList => ({
  version: 1, currency: "ZAR", month, household: false, coordinatorId: null, meId: ME, plans, missingRates: 0,
});

/** GET /groups/{G}/plans/{planId}. */
export const planDetail = (plan: PlanResource): PlanResourceDetail => ({
  version: 1, currency: "ZAR", month: plan.dueOn?.slice(0, 7) ?? "2026-12", meId: ME, plan, activity: [], missingRates: 0, items: null,
});
