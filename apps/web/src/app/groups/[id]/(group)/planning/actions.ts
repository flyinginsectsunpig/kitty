"use server";

import { randomUUID } from "node:crypto";
import { isUuid, planning, type Plan, type PlanInput } from "@kitty/core";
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
