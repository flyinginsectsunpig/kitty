"use server";

import { randomUUID } from "node:crypto";
import { groupKindSwitchError, isGroupKind, isUuid, planning, type Plan, type PlanInput } from "@kitty/core";
import { getLedger } from "@/lib/ledger";

export async function updatePlan(groupId: string, month: string, version: number, change?: PlanInput) {
  if (!isUuid(groupId)) throw new Error("Unknown group.");
  const ledger = await getLedger();
  const api = planning(ledger, groupId, randomUUID);
  try {
    const plan = change ? await api.submit({version,month} as Plan, change) : await api.read(month || undefined);
    return {plan};
  } catch {
    return {error:"Couldn’t update the plan. Refresh to check access, amounts and recent changes."};
  }
}

/** Switches the group between Casual and Household. The ledger decides who may, and refuses while pots hold money; this
 * checks the request is well formed and words a refusal without passing on the ledger's detail. */
export async function switchGroupKind(groupId: string, kind: unknown) {
  if (!isUuid(groupId) || !isGroupKind(kind)) return {error:"Kitty couldn't switch this group. Refresh and try again."};
  const ledger = await getLedger();
  try {
    const {data, response} = await ledger.PATCH("/groups/{groupId}", {
      params: {path: {groupId}}, body: {kind}, headers: {"Idempotency-Key": randomUUID()},
    });
    return data ? {ok: true} : {error: groupKindSwitchError(response.status, kind)};
  } catch {
    return {error: groupKindSwitchError(0, kind)};
  }
}
