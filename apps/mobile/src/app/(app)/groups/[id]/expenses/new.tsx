import type { ExpenseWriteDto, RecurringWriteDto } from "@kitty/api-client";
import { draftToForm, newExpenseForm } from "@kitty/core";
import { supportedCurrencies } from "@kitty/money";
import { randomUUID } from "expo-crypto";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useMemo } from "react";
import { useBudgetSource } from "../../../../../components/ExpenseBudget";
import { ExpenseForm } from "../../../../../components/ExpenseForm";
import { useGroup } from "../../../../../group/GroupContext";
import { formPeople } from "../../../../../group/people";
import { useCloseForm } from "../../../../../group/useCloseForm";
import { noteSaved } from "../../../../../groups/justSaved";
import { useFetchRate } from "../../../../../hooks/useFetchRate";
import { useLedger } from "../../../../../ledger";
import { useOffline } from "../../../../../offline/OfflineProvider";
import { takeDraft } from "../../../../../plain-entry/handOver";

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export default function NewExpenseScreen() {
  const ledger = useLedger();
  const router = useRouter();
  const { group, me } = useGroup();
  const { draft, payer, title, currency } = useLocalSearchParams<{ draft?: string; payer?: string; title?: string; currency?: string }>();
  const initial = useMemo(() => {
    // Edit on a sentence's card: start from what was read (handed over in memory, once).
    const handed = draft === "1" ? takeDraft(group.id) : null;
    if (handed?.expense) {
      try {
        return draftToForm(handed, { id: randomUUID() });
      } catch {
        // A currency Kitty doesn't support: start from an empty form rather than crash.
      }
    }
    // payer: "Add the bill" after a roulette spin. All three: "Split it evenly" on an empty slip.
    const known = currency && supportedCurrencies.includes(currency) ? currency : group.baseCurrency;
    const blank = newExpenseForm({ id: randomUUID(), today: today(), currency: known, meId: me.id, memberIds: group.members.map((m) => m.id), payerId: payer });
    // A household starts by whole shares, 1 each, shown per person before saving; a casual group equally. Only here, at
    // the start: a handed-over draft keeps its split, and anything changed afterwards stays as changed.
    const form = group.kind === "household"
      ? { ...blank, method: "shares" as const, participants: blank.participants.map((p) => ({ ...p, value: "1" })) }
      : blank;
    return title ? { ...form, description: title.slice(0, 120) } : form;
  }, [group, me.id, draft, payer, title, currency]);
  const close = useCloseForm();
  const { online, enqueue } = useOffline();
  // No connection (or it drops mid-save): the expense is queued on the phone with this id and key, and syncs later
  // (phase 6a). A refusal from the ledger still shows in the form.
  const save = useCallback(
    async (body: ExpenseWriteDto, key: string) => {
      const note = (queued: boolean) => noteSaved({ groupId: group.id, expenseId: body.id, amountMinor: body.amountMinor, currency: body.currency, queued });
      const queue = async () => {
        await enqueue({ id: body.id, groupId: group.id, groupName: group.name, idempotencyKey: key, body });
        note(true);
        return { data: undefined, response: new Response(null, { status: 202 }) };
      };
      if (!online) return queue();
      try {
        const result = await ledger.POST("/groups/{groupId}/expenses", { params: { path: { groupId: group.id } }, body, headers: { "Idempotency-Key": key } });
        if (result.response.ok) note(false);
        return result;
      } catch {
        return queue();
      }
    },
    [ledger, group.id, group.name, online, enqueue],
  );

  const fetchRate = useFetchRate(group.id);
  const budget = useBudgetSource(group.id, null);
  // Repeating schedules stay online-only.
  const saveRecurring = useCallback(
    async (body: RecurringWriteDto, key: string) =>
      online
        ? ledger.POST("/groups/{groupId}/recurring", { params: { path: { groupId: group.id } }, body, headers: { "Idempotency-Key": key } })
        : { error: { code: "offline" }, response: new Response(null, { status: 503 }) },
    [ledger, group.id, online],
  );

  return (
    <ExpenseForm group={group} title="Add an expense" onClose={close} members={formPeople(group, me.id)} initial={initial} submitLabel="Save expense"
      save={save} onSaved={() => router.dismissTo(`/groups/${group.id}`)} groupCurrency={group.baseCurrency} fetchRate={fetchRate}
      saveRecurring={saveRecurring} repeat={{ initial: "none", endsOn: "" }} budget={budget} />
  );
}
