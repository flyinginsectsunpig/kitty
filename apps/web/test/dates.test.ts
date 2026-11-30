import { expect, test } from "vitest";
import { calendarDate } from "@/lib/dates";

test("only real calendar dates pass", () => {
  expect(calendarDate("2026-02-28")).toBe("2026-02-28");
  expect(calendarDate("2028-02-29")).toBe("2028-02-29");
  expect(calendarDate("2026-02-31")).toBeUndefined();
  expect(calendarDate("2026-13-01")).toBeUndefined();
  expect(calendarDate("26-1-1")).toBeUndefined();
  expect(calendarDate(undefined)).toBeUndefined();
});
