import { ExpenseList } from "@/components/group/ExpenseList";
import { loadGroup } from "@/lib/group-context";
import { unwrap } from "@/lib/ledger";
import { paidBy } from "@/lib/paid-by";

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" }).format(new Date());

/** The tabs' first page: the expenses. The table and the answer are in the layout. `?by=` shows what one member paid, `?cursor=` goes on from there. */
export default async function GroupPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ cursor?: string; by?: string }>;
}) {
  const { id } = await params;
  const { cursor, by } = await searchParams;
  const { ledger, group, me } = await loadGroup(id);
  const payer = group.members.find((m) => m.id === by);
  const load = async (c?: string) => unwrap(await ledger.GET("/groups/{groupId}/expenses", { params: { path: { groupId: id }, query: { cursor: c, limit: payer ? 100 : 30 } } }));
  const [page, tables, recurring] = await Promise.all([
    payer ? paidBy(load, payer.id, cursor) : load(cursor),
    ledger.GET("/groups/{groupId}/table-sessions", { params: { path: { groupId: id } } }).then(unwrap),
    ledger.GET("/groups/{groupId}/recurring", { params: { path: { groupId: id } } }).then(unwrap),
  ]);

  return (
    <ExpenseList
      key={`${by ?? ""}/${cursor ?? ""}`}
      groupId={id}
      meId={me.id}
      baseCurrency={group.baseCurrency}
      today={today()}
      names={Object.fromEntries(group.members.map((m) => [m.id, m.displayName]))}
      items={page.items}
      nextCursor={page.nextCursor}
      tables={tables}
      recurring={recurring}
      by={payer ? { id: payer.id, name: payer.displayName } : null}
    />
  );
}
