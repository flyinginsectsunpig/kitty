import { recurringForm } from "@kitty/core";
import { ErrorBanner } from "@/components/ErrorBanner";
import { ExpenseForm } from "@/components/ExpenseForm";
import { loadGroup } from "@/lib/group-context";
import { unwrap } from "@/lib/ledger";
import { fetchRate } from "../../../actions";

export default async function RecurringPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; scheduleId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { id, scheduleId } = await params;
  const { error } = await searchParams;
  const { ledger, group, me } = await loadGroup(id);
  const schedule = unwrap(await ledger.GET("/groups/{groupId}/recurring/{scheduleId}", { params: { path: { groupId: id, scheduleId } } }));
  const { form, frequency, endsOn } = recurringForm(schedule, group.members.map((m) => m.id), me.id);

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold wrap-anywhere">Repeating expense</h2>
      <p className="text-sm text-(--muted)">
        {schedule.paused ? "Paused: nothing is added until you resume it." : "Changes apply to the next ones; expenses already added stay as they are."}
      </p>
      <ErrorBanner code={error} />
      <ExpenseForm
        kind="schedule"
        groupId={id}
        meId={me.id}
        members={group.members.map((m) => ({ id: m.id, displayName: m.displayName }))}
        today={new Date().toISOString().slice(0, 10)}
        groupCurrency={group.baseCurrency}
        fetchRate={fetchRate}
        initial={form}
        paused={schedule.paused}
        repeat={{ initial: frequency, endsOn, dateLocked: schedule.lastAddedOn !== null, required: true }}
      />
    </div>
  );
}
