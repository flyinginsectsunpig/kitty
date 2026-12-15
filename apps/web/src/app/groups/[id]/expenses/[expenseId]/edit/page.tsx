import { editExpenseForm } from "@kitty/core";
import { ErrorBanner } from "@/components/ErrorBanner";
import { ExpenseForm } from "@/components/ExpenseForm";
import { PlainPage } from "@/components/frame/PlainPage";
import { loadGroup } from "@/lib/group-context";
import { unwrap } from "@/lib/ledger";
import { deleteExpense, fetchRate, saveExpense } from "../../../actions";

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

  const deleteForm = (
    <form action={deleteExpense}>
      <input type="hidden" name="groupId" value={id} />
      <input type="hidden" name="expenseId" value={expense.id} />
      <input type="hidden" name="idempotencyKey" value={crypto.randomUUID()} />
      <button className="btn-secondary w-full text-owes">Delete expense</button>
    </form>
  );

  if (expense.split.method === "itemized") {
    return (
      <PlainPage title={expense.description} back={`/groups/${id}`} group={group}>
        <ErrorBanner code={error} />
        <p className="card text-sm text-stone-600 dark:text-stone-400">
          This bill was split item by item at the table, so it can&apos;t be edited here. To change it, delete it and split
          the bill again.
        </p>
        {deleteForm}
      </PlainPage>
    );
  }

  return (
    <PlainPage title="Edit expense" back={`/groups/${id}`} group={group}>
      <ErrorBanner code={error} />
      <ExpenseForm
        groupId={id}
        members={group.members.map((m) => ({ id: m.id, displayName: m.id === me.id ? "You" : m.displayName }))}
        idempotencyKey={crypto.randomUUID()}
        action={saveExpense}
        submitLabel="Save changes"
        groupCurrency={group.baseCurrency}
        fetchRate={fetchRate}
        saved={expense}
        initial={editExpenseForm(expense, group.members.map((m) => m.id), me.id)}
      />
      {deleteForm}
    </PlainPage>
  );
}
