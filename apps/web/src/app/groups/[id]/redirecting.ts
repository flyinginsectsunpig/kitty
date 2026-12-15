"use server";

import { redirect } from "next/navigation";
import type { Saved } from "@/lib/saved";
import * as actions from "./actions";

/*
 * What the forms that haven't been rewritten yet submit to: the action, then the redirect it always did. Each goes when its form is
 * rewritten for `useSave` (the expense forms, People, Settle up).
 */

const field = (form: FormData, name: string) => String(form.get(name) ?? "");
const to = (path: string, result: Saved<unknown>, then: string): never => {
  if (!result.ok) redirect(`${path}${path.includes("?") ? "&" : "?"}error=${result.error}`);
  redirect(then);
};

export async function saveExpenseThenGo(form: FormData) {
  const groupId = field(form, "groupId");
  const body = JSON.parse(field(form, "payload")) as { id: string; version: number | null };
  const recurring = form.get("kind") === "recurring";
  const here = body.version === null ? `/groups/${groupId}/expenses/new` : recurring ? `/groups/${groupId}/recurring/${body.id}` : `/groups/${groupId}/expenses/${body.id}/edit`;
  return to(here, await actions.saveExpense(form), `/groups/${groupId}`);
}

export async function saveRecurringThenGo(form: FormData) {
  const groupId = field(form, "groupId");
  const body = JSON.parse(field(form, "payload")) as { id: string; version: number | null };
  return to(body.version === null ? `/groups/${groupId}/expenses/new` : `/groups/${groupId}/recurring/${body.id}`, await actions.saveRecurring(form), `/groups/${groupId}`);
}

export async function changeRecurringThenGo(form: FormData) {
  const groupId = field(form, "groupId");
  const scheduleId = field(form, "scheduleId");
  const here = `/groups/${groupId}/recurring/${scheduleId}`;
  return to(here, await actions.changeRecurring(form), field(form, "op") === "delete" ? `/groups/${groupId}` : here);
}

export async function deleteExpenseThenGo(form: FormData) {
  const groupId = field(form, "groupId");
  return to(`/groups/${groupId}/expenses/${field(form, "expenseId")}/edit`, await actions.deleteExpense(form), `/groups/${groupId}`);
}

export async function addPlaceholderThenGo(form: FormData) {
  const members = `/groups/${field(form, "groupId")}/members`;
  return to(members, await actions.addPlaceholder(form), members);
}

export async function createInviteThenGo(form: FormData) {
  const members = `/groups/${field(form, "groupId")}/members`;
  const result = await actions.createInvite(form);
  return to(members, result, result.ok ? `${members}?invite=${encodeURIComponent(result.data.token)}` : members);
}

export async function updateMyDetailsThenGo(form: FormData) {
  const members = `/groups/${field(form, "groupId")}/members`;
  return to(members, await actions.updateMyDetails(form), `${members}?saved=1`);
}

export async function recordSettlementThenGo(form: FormData) {
  const settle = `/groups/${field(form, "groupId")}/settle`;
  return to(settle, await actions.recordSettlement(form), `${settle}?settled=1`);
}

export async function deleteSettlementThenGo(form: FormData) {
  const settle = `/groups/${field(form, "groupId")}/settle`;
  return to(settle, await actions.deleteSettlement(form), `${settle}?deleted=1`);
}

export async function remindMemberThenGo(form: FormData) {
  const settle = `/groups/${field(form, "groupId")}/settle`;
  return to(settle, await actions.remindMember(form), `${settle}?reminded=1`);
}
