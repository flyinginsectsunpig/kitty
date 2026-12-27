import type { OpenItem } from "@kitty/core";
import { ErrorBanner } from "@/components/ErrorBanner";
import { SettleCards, SettleNotice } from "@/components/group/SettleCards";
import { loadGroup } from "@/lib/group-context";
import { unwrap } from "@/lib/ledger";

export default async function SettlePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; settled?: string; reminded?: string; deleted?: string }>;
}) {
  const { id } = await params;
  const { error, settled, reminded, deleted } = await searchParams;
  const { ledger, group, me } = await loadGroup(id);
  const [balances, recent] = await Promise.all([
    ledger.GET("/groups/{groupId}/balances", { params: { path: { groupId: id } } }).then(unwrap),
    // Recent payments are extra: if they can't be loaded, the section is left out and the transfers still show.
    ledger
      .GET("/groups/{groupId}/settlements", { params: { path: { groupId: id }, query: { limit: 20 } } })
      .then((r) => r.data ?? [])
      .catch(() => []),
  ]);

  // What each payer still owes each receiver item by item, in the transfer's currency, for the ticks. The ticks are
  // optional: if the ledger can't list the items, the transfer is marked as paid without them, as before.
  const transfers = balances.currencies.flatMap((c) => c.transfers.map((t) => ({ ...t, currency: c.currency })));
  const openFor = await Promise.all(
    transfers.map(async (t): Promise<OpenItem[]> => {
      const open = await ledger
        .GET("/groups/{groupId}/open-items", { params: { path: { groupId: id }, query: { from: t.fromMemberId, to: t.toMemberId } } })
        .then((r) => r.data)
        .catch(() => undefined);
      return (open?.currencies.find((c) => c.currency === t.currency)?.fromOwes ?? []).map((o) => ({
        expenseId: o.item.expenseId,
        description: o.item.description,
        date: o.item.date,
        openMinor: o.open.minor,
      }));
    }),
  );

  return (
    <div className="space-y-4">
      <ErrorBanner code={error} />
      <SettleNotice settled={settled} reminded={reminded} deleted={deleted} />
      <SettleCards
        groupId={id}
        meId={me.id}
        baseCurrency={group.baseCurrency}
        balances={balances}
        recent={recent}
        open={Object.fromEntries(transfers.map((t, n) => [`${t.currency}-${t.fromMemberId}-${t.toMemberId}`, openFor[n] ?? []]))}
        details={Object.fromEntries(group.members.map((m) => [m.id, m.paymentDetails]))}
        names={Object.fromEntries(group.members.map((m) => [m.id, m.displayName]))}
        canRemind={Object.fromEntries(group.members.map((m) => [m.id, m.userId !== null]))}
      />
    </div>
  );
}
