/** A new one-off expense that has just been saved, on its way to its group's page, which shows it as a coin. */
export type SavedExpense = { groupId: string; expenseId: string; amountMinor: number; currency: string; queued: boolean };

// In memory, like plain-entry/handOver: amounts stay out of navigation state and logs.
let pending: SavedExpense | null = null;

export function noteSaved(e: SavedExpense): void {
  pending = e;
}

/** What was just saved in this group, once. Another group's is dropped. */
export function takeSaved(groupId: string): SavedExpense | null {
  const saved = pending?.groupId === groupId ? pending : null;
  pending = null;
  return saved;
}
