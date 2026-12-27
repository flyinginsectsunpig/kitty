import type { ExpenseDto, ExpensePageDto } from "@kitty/api-client";
import { expect, test, vi } from "vitest";
import { paidBy } from "@/lib/paid-by";

const expense = (id: string, payer: string) => ({ id, payers: [{ memberId: payer }] }) as unknown as ExpenseDto;
const page = (items: ExpenseDto[], nextCursor: string | null): ExpensePageDto => ({ items, nextCursor });

test("keeps what the member paid, and where the next page starts", async () => {
  const load = vi.fn(async (cursor?: string) => (cursor === undefined ? page([expense("a", "sam"), expense("b", "me")], "c1") : page([expense("c", "sam")], null)));
  const result = await paidBy(load, "sam");
  expect(result.items.map((e) => e.id)).toEqual(["a", "c"]);
  expect(result.nextCursor).toBeNull();
  expect(load.mock.calls.map((c) => c[0])).toEqual([undefined, "c1"]);
});

test("starts at the cursor it is given", async () => {
  const load = vi.fn(async () => page([expense("a", "sam")], null));
  await paidBy(load, "sam", "c9");
  expect(load).toHaveBeenCalledWith("c9");
});

test("stops after five pages and passes the cursor on", async () => {
  let n = 0;
  const load = vi.fn(async () => page([expense(`x${n}`, "me")], `c${++n}`));
  const result = await paidBy(load, "sam");
  expect(load).toHaveBeenCalledTimes(5);
  expect(result.items).toEqual([]);
  expect(result.nextCursor).toBe("c5");
});
