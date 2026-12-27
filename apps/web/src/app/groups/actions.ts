"use server";

import { groupEntry, isGroupKind } from "@kitty/core";
import { redirect } from "next/navigation";
import { getLedger, problemCode } from "@/lib/ledger";

async function required(form: FormData, name: string): Promise<string> {
  const value = form.get(name);
  if (typeof value !== "string" || value.length === 0) throw new Error(`Missing form field '${name}'.`);
  return value;
}

/** Each form renders its own Idempotency-Key, so a double-submit replays instead of duplicating. */
async function keyed(form: FormData) {
  return { headers: { "Idempotency-Key": await required(form, "idempotencyKey") } };
}

export async function createGroup(form: FormData) {
  const ledger = await getLedger();
  const id = await required(form, "groupId");
  // A form without a kind makes a casual group; anything else that isn't a kind goes back instead of to the ledger.
  const kind = form.get("kind") ?? "casual";
  if (!isGroupKind(kind)) redirect("/groups/new?error=unexpected");
  const { error } = await ledger.POST("/groups", {
    body: { id, name: String(form.get("name") ?? ""), baseCurrency: await required(form, "baseCurrency"), kind },
    ...(await keyed(form)),
  });
  if (error) redirect(`/groups/new?error=${problemCode(error)}`);
  redirect(groupEntry({ id, kind }).path);
}

export async function acceptInvite(form: FormData) {
  const ledger = await getLedger();
  const token = await required(form, "token");
  const { data, error } = await ledger.POST("/invites/{token}/accept", {
    params: { path: { token } },
    ...(await keyed(form)),
  });
  if (error || !data) redirect(`/invite/${encodeURIComponent(token)}?error=${problemCode(error)}`);
  redirect(`/groups/${data.id}`);
}
