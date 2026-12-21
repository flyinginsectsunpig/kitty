import type { LedgerClient, LedgerProblem, Schemas } from "@kitty/api-client";

// POST /groups/with-plan for both apps: a new group and its first typed plan, made together or not at all. startGroup sends
// it with the generated client; startGroupWithPlan takes any transport shaped like client.POST. Type-only imports, so Node
// can load this file as is.

export const START_PATH = "/groups/with-plan";

/** Fields the ledger refuses as null, required here so that request can't be built. */
type Given<T, K extends keyof T> = Omit<T, K> & { [P in K]-?: NonNullable<T[P]> };

type PlanBody = Given<Schemas["CreatePlanRequest"], "kind">;

/** The body the ledger takes: the group as POST /groups does, and the plan as POST /groups/{groupId}/plans does, at version 0. */
export type StartRequest = Omit<Schemas["CreateGroupWithPlanRequest"], "plan"> & { plan: PlanBody };
/** The new group as GET /groups/{groupId} shows it, and its plan as GET /groups/{groupId}/plans/{planId} does. */
export type Started = Schemas["GroupWithPlanDto"];

/**
 * What the caller fills in. IDs are made for them unless they bring their own. A new board is always at version 0 and a
 * pot is held by the creator, whose member ID the ledger makes, so neither a version nor a holder is taken.
 */
export type StartDraft = {
  group: Omit<Schemas["CreateGroupDto"], "id"> & { id?: string };
  plan: Omit<PlanBody, "id" | "version" | "holderId"> & { id?: string };
};

type Reply = { data?: Started; error?: unknown; response: Response };
type Init = { body: StartRequest; headers: { "Idempotency-Key": string } };
/** Sends one request, as openapi-fetch's client.POST(path, init) does; anything thrown means no reply came back. */
export type StartTransport = (path: typeof START_PATH, init: Init) => Promise<Reply>;

/**
 * Why starting failed: no reply at all (status 0), the group's IDs are already used or the same start is still running
 * (409), the group or plan was refused (400), or any other status, a 2xx without a body included.
 */
export type StartFailure = "network" | "conflict" | "refused" | "http";

export class StartRequestError extends Error {
  readonly kind: StartFailure;
  /** The ledger's status, or 0 when no reply came back. */
  readonly status: number;
  /** The ledger's stable error code, such as already_exists or request_in_progress. */
  readonly code: string | undefined;
  readonly problem: LedgerProblem | undefined;
  /** The start's Idempotency-Key; send the same start again to retry it. */
  readonly key: string;

  constructor(kind: StartFailure, status: number, problem: LedgerProblem | undefined, key: string, cause?: unknown) {
    super(failureMessage(kind, status, problem), cause === undefined ? undefined : { cause });
    this.name = "StartRequestError";
    this.kind = kind;
    this.status = status;
    this.code = problem?.code;
    this.problem = problem;
    this.key = key;
  }
}

function failureMessage(kind: StartFailure, status: number, problem: LedgerProblem | undefined): string {
  switch (kind) {
    case "network": return "Couldn't reach Kitty. Check your connection, then try again.";
    case "conflict": return problem?.code === "request_in_progress" ? "Still starting your group. Try again in a moment." :
      "This group has already been started. Refresh your groups to find it.";
    case "refused": return problem?.detail ?? "Check the group and its plan, then try again.";
    case "http": return status >= 200 && status < 300 ? "Kitty's reply was empty. Refresh to see whether it saved." :
      problem?.detail ?? "Couldn't start the group. Try again.";
  }
}

function failure(status: number): StartFailure {
  return status === 409 ? "conflict" : status === 400 ? "refused" : "http";
}

function need(value: unknown, name: string): void {
  if (typeof value !== "string" || value.trim() === "") throw new TypeError(`Starting a group needs a ${name}.`);
}

function frozen<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const inner of Object.values(value)) frozen(inner);
    Object.freeze(value);
  }
  return value;
}

/**
 * A new group and its first plan, built but not sent. The body and its Idempotency-Key, the group's ID, are fixed when it is
 * built, so a caller changing their draft afterwards can't change what a retry sends. send() posts it, and may be called
 * again after a failure to retry it; a send() while one is still out returns that one, and once it has started the group
 * send() returns that result without sending again. Nothing is sent until send() is called and nothing is retried on its own.
 */
export type GroupStart = {
  readonly key: string;
  readonly groupId: string;
  readonly planId: string;
  readonly body: Readonly<StartRequest>;
  send(): Promise<Started>;
};

/** Builds a start. `uuid` makes the IDs the draft leaves out; React Native passes expo-crypto's. */
export function startGroupWithPlan(transport: StartTransport, uuid: () => string, draft: StartDraft): GroupStart {
  if (typeof transport !== "function") throw new TypeError("Starting a group needs a way to send it.");
  if (typeof uuid !== "function") throw new TypeError("Starting a group needs a way to make IDs.");
  if (typeof draft?.group !== "object" || draft.group === null) throw new TypeError("Starting a group needs the group.");
  if (typeof draft.plan !== "object" || draft.plan === null) throw new TypeError("Starting a group needs its first plan.");
  if (draft.plan.kind == null) throw new TypeError("Starting a group needs its first plan's kind.");
  if ("holderId" in draft.plan && draft.plan.holderId != null) {
    throw new TypeError("A new group's pot is held by its creator: leave the holder out.");
  }
  const groupId = draft.group.id ?? uuid();
  need(groupId, "group ID");
  const planId = draft.plan.id ?? uuid();
  need(planId, "plan ID");

  // Kept as text as well: each send hands the transport its own copy, so nothing it does can change a retry.
  const text = JSON.stringify({ group: { ...draft.group, id: groupId }, plan: { ...draft.plan, id: planId, version: 0 } });
  const body = frozen(JSON.parse(text) as StartRequest);
  const key = groupId;
  // Kept once it succeeds, so the group is never asked for again; dropped on failure, so send() can retry.
  let pending: Promise<Started> | undefined;

  async function post(): Promise<Started> {
    let reply: Reply;
    try {
      reply = await transport(START_PATH, { body: JSON.parse(text) as StartRequest, headers: { "Idempotency-Key": key } });
    } catch (cause) {
      throw new StartRequestError("network", 0, undefined, key, cause);
    }
    const { data, error, response } = reply;
    if (response.ok && data !== undefined) return data;
    const problem = typeof error === "object" && error !== null ? (error as LedgerProblem) : undefined;
    throw new StartRequestError(failure(response.status), response.status, problem, key);
  }

  return Object.freeze({
    key,
    groupId,
    planId,
    body,
    send() {
      pending ??= post().catch((error: unknown) => {
        pending = undefined;
        throw error;
      });
      return pending;
    },
  });
}

/**
 * Builds a start sent with the ledger client, which adds the bearer token and keeps the start's own Idempotency-Key. Checked
 * against the generated route, so the body and reply can't drift from what the ledger publishes.
 */
export function startGroup(client: LedgerClient, uuid: () => string, draft: StartDraft): GroupStart {
  if (typeof client?.POST !== "function") throw new TypeError("Starting a group needs a ledger client.");
  return startGroupWithPlan((path, init) => client.POST(path, init), uuid, draft);
}
