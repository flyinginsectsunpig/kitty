"use server";

import type { ExpensePageDto, ExpenseWriteDto, RecurringWriteDto } from "@kitty/api-client";
import { redirect } from "next/navigation";
import { getLedger, problemCode, unwrap } from "@/lib/ledger";
import { paidBy } from "@/lib/paid-by";

function field(form: FormData, name: string): string {
  const value = form.get(name);
  if (typeof value !== "string" || value.length === 0) throw new Error(`Missing form field '${name}'.`);
  return value;
}

function optional(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** Each form renders its own Idempotency-Key, so a double-submit replays instead of duplicating. */
function keyed(form: FormData) {
  return { headers: { "Idempotency-Key": field(form, "idempotencyKey") } };
}

function withError(path: string, error: unknown): never {
  redirect(`${path}${path.includes("?") ? "&" : "?"}error=${problemCode(error)}`);
}

/** The ECB rate for a foreign currency on a date, for the forms to show; null when pulse can't answer. */
export async function fetchRate(groupId: string, currency: string, date: string): Promise<{ rate: string; rateDate: string } | null> {
  const ledger = await getLedger();
  const { data } = await ledger.GET("/groups/{groupId}/fx-rate", { params: { path: { groupId }, query: { currency, date } } });
  return data ? { rate: data.rate, rateDate: data.rateDate } : null;
}

export async function saveExpense(form: FormData) {
  if (form.get("kind") === "recurring") return saveRecurring(form);
  const groupId = field(form, "groupId");
  const body = JSON.parse(field(form, "payload")) as ExpenseWriteDto;
  const ledger = await getLedger();
  const path = { params: { path: { groupId } }, body, ...keyed(form) };

  if (body.version === null) {
    const { error } = await ledger.POST("/groups/{groupId}/expenses", path);
    if (error) withError(`/groups/${groupId}/expenses/new`, error);
  } else {
    const { error } = await ledger.PUT("/groups/{groupId}/expenses/{expenseId}", {
      ...path,
      params: { path: { groupId, expenseId: body.id } },
    });
    if (error) withError(`/groups/${groupId}/expenses/${body.id}/edit`, error);
  }
  redirect(`/groups/${groupId}`);
}

/** Creates or updates a repeating expense (the expense form with "Repeat" set). */
export async function saveRecurring(form: FormData) {
  const groupId = field(form, "groupId");
  const body = JSON.parse(field(form, "payload")) as RecurringWriteDto;
  const ledger = await getLedger();
  if (body.version === null) {
    const { error } = await ledger.POST("/groups/{groupId}/recurring", { params: { path: { groupId } }, body, ...keyed(form) });
    if (error) withError(`/groups/${groupId}/expenses/new`, error);
  } else {
    const { error } = await ledger.PUT("/groups/{groupId}/recurring/{scheduleId}", {
      params: { path: { groupId, scheduleId: body.id } },
      body,
      ...keyed(form),
    });
    if (error) withError(`/groups/${groupId}/recurring/${body.id}`, error);
  }
  redirect(`/groups/${groupId}`);
}

/** Pause, resume or delete a schedule (form field "op"). */
export async function changeRecurring(form: FormData) {
  const groupId = field(form, "groupId");
  const scheduleId = field(form, "scheduleId");
  const op = field(form, "op");
  const ledger = await getLedger();
  const path = { params: { path: { groupId, scheduleId } }, ...keyed(form) };
  const { error } =
    op === "pause"
      ? await ledger.POST("/groups/{groupId}/recurring/{scheduleId}/pause", path)
      : op === "resume"
        ? await ledger.POST("/groups/{groupId}/recurring/{scheduleId}/resume", path)
        : await ledger.DELETE("/groups/{groupId}/recurring/{scheduleId}", path);
  if (error) withError(`/groups/${groupId}/recurring/${scheduleId}`, error);
  redirect(op === "delete" ? `/groups/${groupId}` : `/groups/${groupId}/recurring/${scheduleId}`);
}

export async function deleteExpense(form: FormData) {
  const groupId = field(form, "groupId");
  const expenseId = field(form, "expenseId");
  const ledger = await getLedger();
  const { error } = await ledger.DELETE("/groups/{groupId}/expenses/{expenseId}", {
    params: { path: { groupId, expenseId } },
    ...keyed(form),
  });
  if (error) withError(`/groups/${groupId}/expenses/${expenseId}/edit`, error);
  redirect(`/groups/${groupId}`);
}

export async function addPlaceholder(form: FormData) {
  const groupId = field(form, "groupId");
  const ledger = await getLedger();
  const { error } = await ledger.POST("/groups/{groupId}/members", {
    params: { path: { groupId } },
    body: { displayName: String(form.get("displayName") ?? "") },
    ...keyed(form),
  });
  if (error) withError(`/groups/${groupId}/members`, error);
  redirect(`/groups/${groupId}/members`);
}

export async function createInvite(form: FormData) {
  const groupId = field(form, "groupId");
  const memberId = form.get("memberId");
  const ledger = await getLedger();
  const { data, error } = await ledger.POST("/groups/{groupId}/invites", {
    params: { path: { groupId } },
    body: { memberId: typeof memberId === "string" && memberId ? memberId : null },
    ...keyed(form),
  });
  if (error || !data) withError(`/groups/${groupId}/members`, error);
  redirect(`/groups/${groupId}/members?invite=${encodeURIComponent(data.token)}`);
}

export async function updateMyDetails(form: FormData) {
  const groupId = field(form, "groupId");
  const memberId = field(form, "memberId");
  const ledger = await getLedger();
  const { error } = await ledger.PATCH("/groups/{groupId}/members/{memberId}", {
    params: { path: { groupId, memberId } },
    body: {
      displayName: String(form.get("displayName") ?? ""),
      paymentDetails: String(form.get("paymentDetails") ?? ""),
    },
    ...keyed(form),
  });
  if (error) withError(`/groups/${groupId}/members`, error);
  redirect(`/groups/${groupId}/members?saved=1`);
}

/** Settle up's ticked items: repeated "cover" fields, each "expenseId:amountMinor". */
function covers(form: FormData): { expenseId: string; amountMinor: number }[] {
  return form.getAll("cover").map((value) => {
    const [expenseId, amount] = typeof value === "string" ? value.split(":") : [];
    const amountMinor = Number(amount);
    if (!expenseId || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw new Error(`Bad cover field '${String(value)}'.`);
    return { expenseId, amountMinor };
  });
}

export async function recordSettlement(form: FormData) {
  const groupId = field(form, "groupId");
  const covered = covers(form);
  const ledger = await getLedger();
  const { error } = await ledger.POST("/groups/{groupId}/settlements", {
    params: { path: { groupId } },
    body: {
      id: field(form, "settlementId"),
      fromMemberId: field(form, "fromMemberId"),
      toMemberId: field(form, "toMemberId"),
      currency: field(form, "currency"),
      amountMinor: Number(field(form, "amountMinor")),
      // Present only when the person typed a rate; otherwise the ledger uses today's ECB rate.
      fxRate: optional(form, "fxRate"),
      paidInGroupCurrency: form.get("paidInGroupCurrency") === "on",
      // Nothing ticked: a payment not tied to an item, as before.
      covers: covered.length > 0 ? covered : undefined,
    },
    ...keyed(form),
  });
  if (error) withError(`/groups/${groupId}/settle`, error);
  redirect(`/groups/${groupId}/settle?settled=1`);
}

/** Deletes a payment from Settle up's Recent payments; the items it covered are open again. */
export async function deleteSettlement(form: FormData) {
  const groupId = field(form, "groupId");
  const settlementId = field(form, "settlementId");
  const ledger = await getLedger();
  const { error } = await ledger.DELETE("/groups/{groupId}/settlements/{settlementId}", {
    params: { path: { groupId, settlementId } },
    ...keyed(form),
  });
  if (error) withError(`/groups/${groupId}/settle`, error);
  redirect(`/groups/${groupId}/settle?deleted=1`);
}

/** Reminds someone what they owe the signed-in person (the ledger works out the amount; once a day each). */
export async function remindMember(form: FormData) {
  const groupId = field(form, "groupId");
  const ledger = await getLedger();
  const { error } = await ledger.POST("/groups/{groupId}/reminders", {
    params: { path: { groupId } },
    body: { memberId: field(form, "memberId") },
    ...keyed(form),
  });
  if (error) withError(`/groups/${groupId}/settle`, error);
  redirect(`/groups/${groupId}/settle?reminded=1`);
}

/** The next page of the expense list, for "Older expenses": everything, or only what one member paid. */
export async function moreExpenses(groupId: string, cursor: string, by: string | null): Promise<ExpensePageDto> {
  const ledger = await getLedger();
  const load = async (c?: string) => unwrap(await ledger.GET("/groups/{groupId}/expenses", { params: { path: { groupId }, query: { cursor: c, limit: by ? 100 : 30 } } }));
  return by ? paidBy(load, by, cursor) : load(cursor);
}
