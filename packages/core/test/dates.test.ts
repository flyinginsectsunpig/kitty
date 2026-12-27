import { expect, test } from "vitest";
import { friendlyDay } from "../src/dates";

const today = "2026-11-30";

test("today and yesterday by name", () => {
  expect(friendlyDay("2026-11-30", today)).toBe("Today");
  expect(friendlyDay("2026-11-29", today)).toBe("Yesterday");
});

test("yesterday across a month and a year boundary", () => {
  expect(friendlyDay("2026-11-30", "2026-12-01")).toBe("Yesterday");
  expect(friendlyDay("2026-12-31", "2027-01-01")).toBe("Yesterday");
});

test("this year as day and month, other years with the year", () => {
  expect(friendlyDay("2026-11-18", today)).toBe("18 Nov");
  expect(friendlyDay("2025-11-18", today)).toBe("18 Nov 2025");
  expect(friendlyDay("2027-01-02", today)).toBe("2 Jan 2027");
});

test("anything that isn't a date shows as given", () => {
  expect(friendlyDay("soon", today)).toBe("soon");
});
