import type { LedgerClient, Schemas } from "@kitty/api-client";

export type PlanItem = Omit<Schemas["PlanItemDto"], "kind"> & {
  kind: "bill" | "collection" | "budget" | "goal";
};
export type PlanEvent = Schemas["PlanEventDto"];
export type Plan = Omit<Schemas["PlanDto"], "items"> & { items: PlanItem[] };
export type PlanInput = Partial<Omit<Schemas["PlanCommand"], "version" | "id" | "month">> & { action: string };

export function planning(client: LedgerClient, groupId: string, uuid: () => string) {
  const route = "/groups/{groupId}/planning";
  const path = { groupId };
  function result(value: { data?: Schemas["PlanDto"]; response: Response; error?: unknown }) {
    if (value.data) return value.data as Plan;
    const problem = value.error as { detail?: string } | undefined;
    throw new Error(value.response.status === 409 ? "The plan changed. Refresh and check before trying again." :
      value.response.status === 404 ? "This group or record is no longer available." :
      problem?.detail ?? "Couldn’t update the plan. Refresh and try again.");
  }
  return {
    async read(month?: string) {
      return result(await client.GET(route, { params: { path, query: { month } } }));
    },
    async submit(plan: Plan, input: PlanInput) {
      const id = uuid();
      return result(await client.POST(route, {
        params: { path }, headers: { "Idempotency-Key": id },
        body: { amountMinor: 0, monthly: false, estimated: false, pooled: false, ...input, id, version: plan.version, month: plan.month },
      }));
    },
  };
}
