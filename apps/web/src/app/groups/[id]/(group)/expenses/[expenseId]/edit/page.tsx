import { Documents } from "@/components/group/Documents";
import { editExpenseForm } from "@kitty/core";
import { ErrorBanner } from "@/components/ErrorBanner";
import { ExpenseForm, ItemizedExpense } from "@/components/ExpenseForm";
import { loadGroup } from "@/lib/group-context";
import { unwrap } from "@/lib/ledger";
import { fetchRate } from "../../../../actions";

export default async function EditExpensePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; expenseId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { id, expenseId } = await params;
  const { error } = await searchParams;
  const { ledger, group, me } = await loadGroup(id);
  const expense = unwrap(
    await ledger.GET("/groups/{groupId}/expenses/{expenseId}", { params: { path: { groupId: id, expenseId } } }),
  );

  if (expense.split.method === "itemized") {
    return (
      <div className="space-y-4">
        <h2 className="text-xl font-bold wrap-anywhere">{expense.description}</h2>
        <ErrorBanner code={error} />
      <Documents groupId={id} kind="expense" parentId={expense.id} />
        <ItemizedExpense groupId={id} expenseId={expense.id} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold wrap-anywhere">Edit expense</h2>
      <ErrorBanner code={error} />
      <Documents groupId={id} kind="expense" parentId={expense.id} />
      <ExpenseForm
        kind="edit"
        groupId={id}
        meId={me.id}
        members={group.members.map((m) => ({ id: m.id, displayName: m.displayName }))}
        today={new Date().toISOString().slice(0, 10)}
        groupCurrency={group.baseCurrency}
        fetchRate={fetchRate}
        saved={expense}
        initial={editExpenseForm(expense, group.members.map((m) => m.id), me.id)}
      />
    </div>
  );
}
