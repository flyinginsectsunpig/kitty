import { expect, test } from "vitest";
import { groupColour } from "../src/group/colour";

// Distinct, valid ids without depending on the phone's random source.
const ids = Array.from({ length: 200 }, (_, i) => `${(i * 2654435761 >>> 0).toString(16).padStart(8, "0")}-1111-4111-8111-${(i * 40503).toString(16).padStart(12, "0")}`);

test("a group always gets the same colour, whatever the case of its id", () => {
  const id = "AbCdEf12-1111-4111-8111-abcdefABCDEF";
  expect(groupColour({ id })).toBe(groupColour({ id }));
  expect(groupColour({ id: id.toUpperCase() })).toBe(groupColour({ id: id.toLowerCase() }));
});

test("all five colours come up, none of them nearly always", () => {
  const counts = new Map<string, number>();
  for (const id of ids) counts.set(groupColour({ id }).name, (counts.get(groupColour({ id }).name) ?? 0) + 1);
  expect(counts.size).toBe(5);
  expect(Math.max(...counts.values())).toBeLessThanOrEqual(80);
});
