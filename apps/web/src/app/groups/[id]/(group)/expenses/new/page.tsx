import { newExpenseForm } from "@kitty/core";
import { ErrorBanner } from "@/components/ErrorBanner";
import { ExpenseForm } from "@/components/ExpenseForm";
import { loadGroup } from "@/lib/group-context";
import { fetchRate } from "../../../actions";

export default async function NewExpensePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; draft?: string; payer?: string }>;
}) {
  const { id } = await params;
  const { error, draft, payer } = await searchParams;
  const { group, me } = await loadGroup(id);
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold wrap-anywhere">Add an expense</h2>
      <ErrorBanner code={error} />
      <ExpenseForm
        kind="new"
        groupId={id}
        meId={me.id}
        members={group.members.map((m) => ({ id: m.id, displayName: m.displayName }))}
        today={today}
        groupCurrency={group.baseCurrency}
        fetchRate={fetchRate}
        repeat={{ initial: "none", endsOn: "" }}
        fromDraft={draft === "1"}
        initial={newExpenseForm({
          id: crypto.randomUUID(),
          today,
          currency: group.baseCurrency,
          meId: me.id,
          memberIds: group.members.map((m) => m.id),
          payerId: payer, // "Add the bill" after a roulette spin
        })}
      />
    </div>
  );
}
