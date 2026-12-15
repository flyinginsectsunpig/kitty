import type { ExpenseDto, ExpensePageDto } from "@kitty/api-client";

const PAGES = 5;
const WANTED = 30;

/**
 * What one member paid, from the cursor on. The ledger can't filter, so this reads pages of 100 until it has enough or has read five, and
 * says where to go on from, so "Older expenses" carries on where this stopped.
 */
export async function paidBy(load: (cursor?: string) => Promise<ExpensePageDto>, memberId: string, cursor?: string): Promise<ExpensePageDto> {
  const items: ExpenseDto[] = [];
  let next: string | null | undefined = cursor;
  for (let read = 0; read < PAGES; read++) {
    const page: ExpensePageDto = await load(next ?? undefined);
    items.push(...page.items.filter((e) => e.payers.some((p) => p.memberId === memberId)));
    next = page.nextCursor;
    if (next === null || items.length >= WANTED) break;
  }
  return { items, nextCursor: next ?? null };
}
