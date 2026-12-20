import type { LedgerClient, LedgerProblem, Schemas } from "@kitty/api-client";

// Typed plans for both apps: /me/plans and /groups/{groupId}/plans/…. Type-only imports, so Node can load this file as is.

export type PlanResourceKind = Schemas["PlanResourceKind"];
export type PlanResource = Schemas["PlanResourceDto"];
export type PlanResourceList = Schemas["PlanResourceListDto"];
export type PlanResourceDetail = Schemas["PlanResourceDetailDto"];
export type MyPlan = Schemas["MyPlanDto"];
export type ListItem = Schemas["ListItemDto"];

/** A request body as the caller fills it in: the operation ID is made for them unless they bring their own. */
type Draft<T extends { id: string }> = Omit<T, "id"> & { id?: string };
/** Fields the ledger refuses as null, required here so that request can't be built. */
type Given<T, K extends keyof T> = Omit<T, K> & { [P in K]-?: NonNullable<T[P]> };

type CreateBody = Given<Schemas["CreatePlanRequest"], "kind">;
type AddItemBody = Given<Schemas["AddListItemRequest"], "text">;
type TickBody = Given<Schemas["SetListItemRequest"], "ticked">;
type OrderBody = Given<Schemas["ReorderListItemsRequest"], "itemIds">;
type CheckoutBody = Given<Schemas["CheckoutListRequest"], "mode" | "date" | "tickedIds">;

export type PlanCreate = Draft<CreateBody>;
export type PlanUpdate = Draft<Schemas["UpdatePlanRequest"]>;
export type PlanContribution = Draft<Schemas["PlanContributionRequest"]>;
export type PlanPledge = Draft<Schemas["PlanPledgeRequest"]>;
export type PlanPayment = Draft<Schemas["PlanPaymentRequest"]>;
export type PlanSpend = Draft<Schemas["PlanSpendRequest"]>;
export type PlanRefund = Draft<Schemas["PlanRefundRequest"]>;
export type PlanWithdrawal = Draft<Schemas["PlanWithdrawalRequest"]>;
export type PlanReversal = Draft<Schemas["PlanReversalRequest"]>;
export type ListItemAdd = Draft<AddItemBody>;
/** The state the item should end in, never a toggle, so a repeat can't flip it back. */
export type ListItemTick = Draft<TickBody>;
export type ListItemOrder = Draft<OrderBody>;
export type ListCheckout = Draft<CheckoutBody>;

/**
 * Why a plan request failed: no reply at all (status 0), the plan changed or the same write is still running (409), not
 * allowed (403), the group or plan is gone (404), or any other status, a 2xx without a body included.
 */
export type PlanFailure = "network" | "conflict" | "forbidden" | "not-found" | "http";

export class PlanRequestError extends Error {
  readonly kind: PlanFailure;
  /** The ledger's status, or 0 when no reply came back. */
  readonly status: number;
  /** The ledger's stable error code, such as plan_changed or request_in_progress. */
  readonly code: string | undefined;
  readonly problem: LedgerProblem | undefined;
  /** A write's operation ID and Idempotency-Key; send the same write again to retry it. Undefined for reads. */
  readonly operationId: string | undefined;

  constructor(kind: PlanFailure, status: number, problem: LedgerProblem | undefined, operationId: string | undefined, cause?: unknown) {
    super(failureMessage(kind, status, problem), cause === undefined ? undefined : { cause });
    this.name = "PlanRequestError";
    this.kind = kind;
    this.status = status;
    this.code = problem?.code;
    this.problem = problem;
    this.operationId = operationId;
  }
}

function failureMessage(kind: PlanFailure, status: number, problem: LedgerProblem | undefined): string {
  switch (kind) {
    case "network": return "Couldn't reach Kitty. Check your connection, then try again.";
    case "conflict": return problem?.code === "request_in_progress" ? "Still saving your last change. Try again in a moment." :
      "The plan changed. Refresh and check before trying again.";
    case "forbidden": return "You can't make this change to the plan.";
    case "not-found": return "This group or plan is no longer available.";
    case "http": return status >= 200 && status < 300 ? "Kitty's reply was empty. Refresh to see whether it saved." :
      problem?.detail ?? "Couldn't update the plan. Refresh and try again.";
  }
}

function failure(status: number): PlanFailure {
  return status === 409 ? "conflict" : status === 403 ? "forbidden" : status === 404 ? "not-found" : "http";
}

type Reply<T> = { data?: T; error?: unknown; response: Response };

/** The reply's typed data, or a PlanRequestError; anything thrown before a reply came back is a network failure. */
async function settle<T>(request: () => Promise<Reply<T>>, operationId?: string): Promise<T> {
  let reply: Reply<T>;
  try {
    reply = await request();
  } catch (cause) {
    throw new PlanRequestError("network", 0, undefined, operationId, cause);
  }
  const { data, error, response } = reply;
  if (response.ok && data !== undefined) return data;
  const problem = typeof error === "object" && error !== null ? (error as LedgerProblem) : undefined;
  throw new PlanRequestError(failure(response.status), response.status, problem, operationId);
}

function need(value: unknown, name: string): void {
  if (typeof value !== "string" || value.trim() === "") throw new TypeError(`A plan request needs a ${name}.`);
}

/**
 * One write, built but not sent. send() posts it, and may be called again to retry it: always the same body, with the
 * operation ID as its Idempotency-Key, so the ledger applies it at most once. Nothing is sent until send() is called and
 * nothing is retried on its own; a send() while one is still out returns that one.
 */
export type PlanWrite<T = PlanResourceDetail> = { readonly id: string; send(): Promise<T> };

type Key = { "Idempotency-Key": string };

/** The caller's plans in every group they're in now, each in its own group's currency. */
export async function myPlans(client: LedgerClient): Promise<MyPlan[]> {
  return settle<MyPlan[]>(() => client.GET("/me/plans"));
}

/** Typed plans in one group. `uuid` makes each write's operation ID; React Native passes expo-crypto's. */
export function planResources(client: LedgerClient, groupId: string, uuid: () => string) {
  need(groupId, "group ID");
  if (typeof uuid !== "function") throw new TypeError("Plan writes need a way to make operation IDs.");
  const group = { path: { groupId } };
  const at = (planId: string) => {
    need(planId, "plan ID");
    return { path: { groupId, planId } };
  };
  const month = (value: string | undefined) => (value === undefined ? {} : { query: { month: value } });

  function write<B extends { id: string }>(draft: Draft<B>, post: (body: B, headers: Key) => Promise<Reply<PlanResourceDetail>>): PlanWrite {
    const id = draft.id ?? uuid();
    need(id, "operation ID");
    // Kept as text: a caller changing their object afterwards can't change what a retry sends.
    const text = JSON.stringify({ ...draft, id });
    let pending: Promise<PlanResourceDetail> | undefined;
    return Object.freeze({
      id,
      send() {
        pending ??= settle(() => post(JSON.parse(text) as B, { "Idempotency-Key": id }), id).finally(() => {
          pending = undefined;
        });
        return pending;
      },
    });
  }

  return {
    async list(forMonth?: string): Promise<PlanResourceList> {
      return settle<PlanResourceList>(() => client.GET("/groups/{groupId}/plans", { params: { ...group, ...month(forMonth) } }));
    },
    async get(planId: string, forMonth?: string): Promise<PlanResourceDetail> {
      const params = { ...at(planId), ...month(forMonth) };
      return settle<PlanResourceDetail>(() => client.GET("/groups/{groupId}/plans/{planId}", { params }));
    },
    create(draft: PlanCreate): PlanWrite {
      return write<CreateBody>(draft, (body, headers) => client.POST("/groups/{groupId}/plans", { params: group, body, headers }));
    },
    update(planId: string, draft: PlanUpdate): PlanWrite {
      const params = at(planId);
      return write<Schemas["UpdatePlanRequest"]>(draft, (body, headers) =>
        client.PATCH("/groups/{groupId}/plans/{planId}", { params, body, headers }));
    },
    contribute(planId: string, draft: PlanContribution): PlanWrite {
      const params = at(planId);
      return write<Schemas["PlanContributionRequest"]>(draft, (body, headers) =>
        client.POST("/groups/{groupId}/plans/{planId}/contributions", { params, body, headers }));
    },
    pledge(planId: string, draft: PlanPledge): PlanWrite {
      const params = at(planId);
      return write<Schemas["PlanPledgeRequest"]>(draft, (body, headers) =>
        client.POST("/groups/{groupId}/plans/{planId}/pledges", { params, body, headers }));
    },
    pay(planId: string, draft: PlanPayment): PlanWrite {
      const params = at(planId);
      return write<Schemas["PlanPaymentRequest"]>(draft, (body, headers) =>
        client.POST("/groups/{groupId}/plans/{planId}/payments", { params, body, headers }));
    },
    spend(planId: string, draft: PlanSpend): PlanWrite {
      const params = at(planId);
      return write<Schemas["PlanSpendRequest"]>(draft, (body, headers) =>
        client.POST("/groups/{groupId}/plans/{planId}/spends", { params, body, headers }));
    },
    refund(planId: string, draft: PlanRefund): PlanWrite {
      const params = at(planId);
      return write<Schemas["PlanRefundRequest"]>(draft, (body, headers) =>
        client.POST("/groups/{groupId}/plans/{planId}/refunds", { params, body, headers }));
    },
    withdraw(planId: string, draft: PlanWithdrawal): PlanWrite {
      const params = at(planId);
      return write<Schemas["PlanWithdrawalRequest"]>(draft, (body, headers) =>
        client.POST("/groups/{groupId}/plans/{planId}/withdrawals", { params, body, headers }));
    },
    reverse(planId: string, draft: PlanReversal): PlanWrite {
      const params = at(planId);
      return write<Schemas["PlanReversalRequest"]>(draft, (body, headers) =>
        client.POST("/groups/{groupId}/plans/{planId}/reversals", { params, body, headers }));
    },
    addItem(planId: string, draft: ListItemAdd): PlanWrite {
      const params = at(planId);
      return write<AddItemBody>(draft, (body, headers) =>
        client.POST("/groups/{groupId}/plans/{planId}/items", { params, body, headers }));
    },
    tickItem(planId: string, itemId: string, draft: ListItemTick): PlanWrite {
      const { path } = at(planId);
      need(itemId, "list item ID");
      const params = { path: { ...path, itemId } };
      return write<TickBody>(draft, (body, headers) =>
        client.PATCH("/groups/{groupId}/plans/{planId}/items/{itemId}", { params, body, headers }));
    },
    reorderItems(planId: string, draft: ListItemOrder): PlanWrite {
      const params = at(planId);
      return write<OrderBody>(draft, (body, headers) =>
        client.PUT("/groups/{groupId}/plans/{planId}/items/order", { params, body, headers }));
    },
    checkout(planId: string, draft: ListCheckout): PlanWrite {
      const params = at(planId);
      return write<CheckoutBody>(draft, (body, headers) =>
        client.POST("/groups/{groupId}/plans/{planId}/checkout", { params, body, headers }));
    },
  };
}
