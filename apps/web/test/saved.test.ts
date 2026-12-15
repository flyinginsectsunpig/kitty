import { expect, test } from "vitest";
import { nextKey, type Saved } from "@/lib/saved";

const fresh = () => "fresh";
const failed = (error: string): Saved => ({ ok: false, error });

test("a lost reply keeps the key, so pressing again is a replay, not a second save", () => {
  expect(nextKey("k", "lost", fresh)).toBe("k");
});

test("a failure that may have gone through keeps the key", () => {
  expect(nextKey("k", failed("unexpected"), fresh)).toBe("k");
  expect(nextKey("k", failed("request_in_progress"), fresh)).toBe("k");
  expect(nextKey("k", failed("502"), fresh)).toBe("k");
});

test("a refusal or a success gets a fresh key", () => {
  expect(nextKey("k", failed("validation_failed"), fresh)).toBe("fresh");
  expect(nextKey("k", { ok: true, data: null }, fresh)).toBe("fresh");
});
