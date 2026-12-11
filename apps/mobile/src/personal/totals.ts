import type { PersonalDto } from "@kitty/api-client";

/** What the home coin needs from someone's bills and pay, in the main currency. */
export type PersonalTotals = {
  unpaid: number; // expected amounts of this period's unpaid bills
  committed: number; // unpaid expected + what was actually paid: the bills' claim on this period's pay
  pay: number | null; // null when not set, or set in another currency
  periodEnd: string; // the period's last day, yyyy-mm-dd
  otherCurrency: number; // bills left out because they aren't in the main currency
};

/** The coin's view of the Personal tab. Bills in another currency are never converted: they're left out and counted. */
export function personalTotals(p: PersonalDto, main: string): PersonalTotals {
  let unpaid = 0;
  let paid = 0;
  let otherCurrency = 0;
  for (const b of p.bills) {
    if (b.currency !== main) {
      otherCurrency += 1;
      continue;
    }
    if (b.paid) paid += b.actualMinor ?? b.expectedMinor;
    else unpaid += b.expectedMinor;
  }
  const pay = p.pay && p.pay.currency === main ? p.pay.payMinor : null;
  return { unpaid, committed: unpaid + paid, pay, periodEnd: p.period.end, otherCurrency };
}
