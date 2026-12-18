"use client";

import type { ExpenseDto, RecurringDto, ActiveTableDto } from "@kitty/api-client";
import { byDay, describeSchedule, expenseAmounts, ICONS, type IconName } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import Link from "next/link";
import { useEffect, useState } from "react";
import { moreExpenses } from "@/app/groups/[id]/actions";
import { Icon } from "@/components/ui/Icon";
import { useScene } from "./scene-context";

const iconOf = (category: string): IconName => (category in ICONS ? (category as IconName) : "other");

/** The list as the expense page shows it. Pointing at or focusing a row shows its shares on the seats. */
export function ExpenseList({ groupId, meId, baseCurrency, today, names, items, nextCursor, tables, recurring, by }: {
  groupId: string;
  meId: string;
  baseCurrency: string;
  today: string;
  names: Record<string, string>;
  items: ExpenseDto[];
  nextCursor: string | null;
  tables: ActiveTableDto[];
  recurring: RecurringDto[];
  by: { id: string; name: string } | null;
}) {
  const [shown, setShown] = useState({ items, nextCursor });
  const [loading, setLoading] = useState(false);
  const { point } = useScene();
  // Going away, for any reason, takes the shares off the seats.
  useEffect(() => () => point(null), [point]);
  const here = `/groups/${groupId}`;
  const suffix = (cursor: string) => `${by ? `by=${encodeURIComponent(by.id)}&` : ""}cursor=${encodeURIComponent(cursor)}`;

  // Opens below when it can; when it can't, the link still goes to the same page by its address.
  const older = async (event: React.MouseEvent) => {
    if (!shown.nextCursor || loading) return;
    event.preventDefault();
    setLoading(true);
    try {
      const more = await moreExpenses(groupId, shown.nextCursor, by?.id ?? null);
      setShown((was) => ({ items: [...was.items, ...more.items.filter((e) => !was.items.some((w) => w.id === e.id))], nextCursor: more.nextCursor }));
    } catch {
      window.location.assign(`${here}?${suffix(shown.nextCursor)}`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        {by ? (
          <>
            <h2 className="min-w-0 flex-1 text-lg font-bold wrap-anywhere">What {by.name} paid</h2>
            <Link href={here} className="quiet">Show everything</Link>
          </>
        ) : (
          <Link href={`${here}/expenses/new`} className="go flex-1">
            <Icon name="plus" size={20} />
            Add an expense
          </Link>
        )}
      </div>

      {!by && <Link href={`${here}/planning`} className="panel flex items-center justify-between gap-3">
        <strong>Plan together</strong>
        <span className="text-sm text-(--muted)">Bills, collections and goals →</span>
      </Link>}
      {!by && tables.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">Bills being split</h2>
          <ul className="space-y-2">
            {tables.map((t) => (
              <li key={t.id}>
                {/* The host goes back to running the bill; anyone else to claiming on it. */}
                <Link href={t.hostedByMe ? `${here}/table/${t.id}` : `/t/${t.id}?g=${groupId}`} className="panel flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate font-medium">{t.title}</span>
                  <span className="shrink-0 text-sm text-(--muted)">
                    {t.status === "locked" ? "locked" : "open"} · {t.hostedByMe ? "you're hosting" : "tap what you had"}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {shown.items.length === 0 ? (
        <p className="panel text-(--muted)">
          {by ? `${by.name} hasn't paid for anything yet.` : "No expenses yet. Add the first one above."}
        </p>
      ) : (
        byDay(shown.items, (e) => e.occurredOn, today).map((day) => (
          <section key={day.day} className="space-y-2">
            <h2 className="text-sm font-semibold text-(--muted)">{day.title}</h2>
            <ul className="panel divide-y divide-(--line) p-0">
              {day.items.map((e) => {
                const mine = e.shares.find((s) => s.memberId === meId)?.amountMinor ?? 0;
                const payer = e.payers.length === 1 ? (e.payers[0]!.memberId === meId ? "You" : (names[e.payers[0]!.memberId] ?? "Someone")) : `${e.payers.length} people`;
                const shares = e.shares.map((s) => ({ memberId: s.memberId, minor: s.amountMinor }));
                return (
                  <li key={e.id} onMouseEnter={() => point(shares, e.currency)} onMouseLeave={() => point(null)} onFocus={() => point(shares, e.currency)} onBlur={() => point(null)}>
                    <Link href={`${here}/expenses/${e.id}/edit`} className="flex items-center gap-3 px-4 py-3 hover:bg-(--subtle)">
                      <Icon name={iconOf(e.category)} size={22} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{e.description}</span>
                        <span className="block truncate text-sm text-(--muted)">{payer} paid {expenseAmounts(e, baseCurrency)}</span>
                      </span>
                      <span className="shrink-0 text-right text-sm text-(--muted) tabular-nums">{mine > 0 ? `Your share ${formatMoney(mine, e.currency)}` : "Not involved"}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}

      {shown.nextCursor && (
        <Link href={`${here}?${suffix(shown.nextCursor)}`} onClick={older} className="quiet w-full" aria-busy={loading}>
          Older expenses
        </Link>
      )}

      {!by && recurring.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">Repeating</h2>
          <ul className="space-y-2">
            {recurring.map((r) => (
              <li key={r.id}>
                <Link href={`${here}/recurring/${r.id}`} className="panel flex flex-col gap-1">
                  <span className="font-medium">{r.description}</span>
                  <span className="text-sm text-(--muted)">{describeSchedule(r)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
