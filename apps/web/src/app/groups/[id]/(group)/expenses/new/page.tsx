import { newExpenseForm } from "@kitty/core";
import { ErrorBanner } from "@/components/ErrorBanner";
import { ExpenseForm } from "@/components/ExpenseForm";
import { loadGroup } from "@/lib/group-context";
import { fetchRate } from "../../../actions";
import { saveExpenseThenGo } from "../../../redirecting";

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

  return (
    <div className="space-y-4">
<h2 className="text-xl font-bold wrap-anywhere">Add an expense</h2>
      <p className="text-sm text-stone-500">{group.name}</p>
      <ErrorBanner code={error} />
      <ExpenseForm
        groupId={id}
        members={group.members.map((m) => ({ id: m.id, displayName: m.id === me.id ? "You" : m.displayName }))}
        idempotencyKey={crypto.randomUUID()}
        action={saveExpenseThenGo}
        submitLabel="Save expense"
        groupCurrency={group.baseCurrency}
        fetchRate={fetchRate}
        repeat={{ initial: "none", endsOn: "" }}
        fromDraft={draft === "1"}
        initial={newExpenseForm({
          id: crypto.randomUUID(),
          today: new Date().toISOString().slice(0, 10),
          currency: group.baseCurrency,
          meId: me.id,
          memberIds: group.members.map((m) => m.id),
          payerId: payer, // "Add the bill" after a roulette spin
        })}
      />
    </div>
  );
}
