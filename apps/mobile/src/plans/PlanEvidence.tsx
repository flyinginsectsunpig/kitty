import { hasPlanEvidence, type PlanResource, type PlanResourceDetail } from "@kitty/core";
import { Documents } from "../groups/Documents";

/**
 * Phase 5: a plan's files, as the planning board offers them, through the ledger's documents routes. A bill has its
 * invoices, which anyone in the group may open and those the ledger lets upload may add, privately or for the group, always
 * asked first. A payment entry has its proof, only ever for the person who made it and anyone it was paid to: nobody
 * else is offered it, and once the entry is reversed it's gone. Nothing is read until asked for, and the ledger checks
 * each request again.
 */

type PlanEvent = PlanResourceDetail["activity"][number];

/**
 * Whether `meId` gets proof controls for `e` on plan `planId`: a payment the ledger still stands by (hasPlanEvidence),
 * of an amount, on this plan, made by them or paid to them.
 */
export function entryProof(e: PlanEvent, planId: string, meId: string): boolean {
  return hasPlanEvidence(e) && Number.isSafeInteger(e.amountMinor) && e.amountMinor > 0 && e.itemId === planId &&
    (e.actorId === meId || e.memberId === meId);
}

/** A bill's invoices; nothing for any other kind of plan. */
export function BillInvoices({ groupId, plan }: { groupId: string; plan: Pick<PlanResource, "id" | "kind"> }) {
  return plan.kind === "bill" ? <Documents groupId={groupId} kind="bill" parentId={plan.id} /> : null;
}

/** An entry's private proof, only where entryProof allows it; `about` says which entry with each button. */
export function EntryProof({ groupId, planId, meId, entry, about }: { groupId: string; planId: string; meId: string; entry: PlanEvent; about: string }) {
  return entryProof(entry, planId, meId) ? <Documents groupId={groupId} kind="entry" parentId={entry.id} about={about} /> : null;
}
