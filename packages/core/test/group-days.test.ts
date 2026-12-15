import { expect, test } from "vitest";
import { byDay } from "../src/group/days";

const e = (id: string, day: string) => ({ id, day });
const group = (items: { id: string; day: string }[]) => byDay(items, (i) => i.day, "2026-12-12").map((d) => [d.title, d.items.map((i) => i.id)]);

test("groups by day in the order given, with friendly names", () => {
  expect(group([e("a", "2026-12-12"), e("b", "2026-12-12"), e("c", "2026-12-11"), e("d", "2026-11-20"), e("e", "2025-11-20")])).toEqual([
    ["Today", ["a", "b"]],
    ["Yesterday", ["c"]],
    ["20 Nov", ["d"]],
    ["20 Nov 2025", ["e"]],
  ]);
});

test("a day split over two pages joined together is one day", () => {
  const first = [e("a", "2026-12-11"), e("b", "2026-11-20")];
  const second = [e("c", "2026-11-20"), e("d", "2026-11-19")];
  expect(group([...first, ...second])).toEqual([["Yesterday", ["a"]], ["20 Nov", ["b", "c"]], ["19 Nov", ["d"]]]);
});

test("nothing gives no days", () => expect(group([])).toEqual([]));
