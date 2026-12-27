import type { GroupSummaryDto } from "@kitty/api-client";

export type Amount = { currency: string; minor: number };

/** What the home coin shows: owe and owed in the main currency, and the other currencies beside them. */
export type CoinTotals = {
  main: string;
  owe: number; // positive minor units in `main`
  owed: number;
  oweExtras: Amount[]; // other currencies, by code, never zero
  owedExtras: Amount[];
  owedGroups: number; // groups where someone owes me
  groupCount: number;
};

/**
 * Adds up my balances across groups. The main currency is the base most of my groups use (the first such group wins a
 * tie), or ZAR with no groups: amounts in different currencies are never compared or converted.
 */
export function coinTotals(groups: readonly GroupSummaryDto[]): CoinTotals {
  const owe = new Map<string, number>();
  const owed = new Map<string, number>();
  let owedGroups = 0;
  for (const g of groups) {
    let owesMe = false;
    for (const { currency, netMinor } of g.myNet) {
      if (netMinor < 0) owe.set(currency, (owe.get(currency) ?? 0) - netMinor);
      if (netMinor > 0) {
        owed.set(currency, (owed.get(currency) ?? 0) + netMinor);
        owesMe = true;
      }
    }
    if (owesMe) owedGroups += 1;
  }
  const main = mainCurrency(groups);
  const extras = (m: Map<string, number>) =>
    [...m].filter(([c]) => c !== main).sort(([a], [b]) => (a < b ? -1 : 1)).map(([currency, minor]) => ({ currency, minor }));
  return { main, owe: owe.get(main) ?? 0, owed: owed.get(main) ?? 0, oweExtras: extras(owe), owedExtras: extras(owed), owedGroups, groupCount: groups.length };
}

function mainCurrency(groups: readonly GroupSummaryDto[]): string {
  const counts = new Map<string, number>();
  for (const g of groups) counts.set(g.baseCurrency, (counts.get(g.baseCurrency) ?? 0) + 1);
  let best = "ZAR";
  let most = 0;
  for (const [currency, count] of counts) if (count > most) [best, most] = [currency, count]; // Map keeps first-seen order
  return best;
}
