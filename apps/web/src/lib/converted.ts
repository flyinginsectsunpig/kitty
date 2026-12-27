import type { BalancesDto } from "@kitty/api-client";
import { formatMoney } from "@kitty/money";

/**
 * The "About ZAR in total" line, or null when it has nothing to add: every open balance is in the group's currency and no older
 * expense lacks a rate.
 */
export function convertedLine(balances: BalancesDto, baseCurrency: string, meId: string): string | null {
  const c = balances.converted;
  if (!c) return null;
  const other = balances.currencies.some((x) => x.currency !== baseCurrency && (x.transfers.length > 0 || x.members.some((m) => m.netMinor !== 0)));
  if (!other && c.excludedCount === 0) return null;
  const mine = c.members.find((m) => m.memberId === meId)?.netMinor ?? 0;
  const total = `About ${c.currency} in total${mine !== 0 ? `: you ${mine > 0 ? "get back" : "owe"} about ${formatMoney(Math.abs(mine), c.currency)}` : ""}.`;
  return c.excludedCount > 0 ? `${total} ${c.excludedCount} older ${c.excludedCount === 1 ? "expense has" : "expenses have"} no rate yet.` : total;
}
