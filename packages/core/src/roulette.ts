import type { SpinDto, SpinEntryDto } from "@kitty/api-client";

/** Whole percentages that add up to 100: floors first, then the largest remainders get a point (earlier wins a tie). */
export function percentages(tickets: readonly number[]): number[] {
  const total = tickets.reduce((a, b) => a + b, 0);
  if (total === 0) return tickets.map(() => 0);
  // Integers throughout: floating-point remainders would break ties unevenly (7 of 15 vs 4 of 15).
  const result = tickets.map((t) => Math.floor((t * 100) / total));
  let left = 100 - result.reduce((a, b) => a + b, 0);
  const byRemainder = tickets.map((t, i) => ({ i, r: (t * 100) % total })).sort((a, b) => b.r - a.r || a.i - b.i);
  for (const { i } of byRemainder) {
    if (left-- <= 0) break;
    result[i]! += 1;
  }
  return result;
}

/** "Sipho 7 tickets (47%)", "You 1 ticket (9%)". */
export function ticketsLabel(entry: Pick<SpinEntryDto, "displayName" | "tickets">, percent: number): string {
  return `${entry.displayName} ${entry.tickets} ${entry.tickets === 1 ? "ticket" : "tickets"} (${percent}%)`;
}

/** A spin in the activity feed: who pays and who spun (by their names in the group), then the chances that applied. */
export function spinActivity(spin: SpinDto): { text: string; detail: string } {
  const text = `Roulette (${spin.mode}): ${spin.winnerDisplayName} pays. Spun by ${spin.spunByDisplayName}`;
  if (spin.mode !== "weighted") return { text, detail: `In it: ${spin.entries.map((e) => e.displayName).join(", ")}` };
  const shares = percentages(spin.entries.map((e) => e.tickets));
  return { text, detail: spin.entries.map((e, i) => ticketsLabel(e, shares[i]!)).join(" · ") };
}

/**
 * The names a spin's highlight steps through, in the list's own order: from `order[start]`, at least `minSteps` long,
 * ending on the winner the ledger already picked.
 */
export function highlightSteps(order: readonly string[], winner: string, start: number, minSteps: number): string[] {
  const n = order.length;
  const at = order.indexOf(winner);
  if (n === 0 || at < 0) return [winner];
  const last = minSteps - 1 + ((((at - start - (minSteps - 1)) % n) + n) % n);
  return Array.from({ length: last + 1 }, (_, i) => order[(start + i) % n]!);
}

/**
 * Whether to send the next spin with the same Idempotency-Key: only when the ledger may still record the first try
 * (no answer, a 5xx, or it's still working on it). Any other answer means the next tap is a new spin.
 */
export function keepSpinKey(status: number | null, code?: string): boolean {
  return status === null || status >= 500 || code === "request_in_progress";
}
