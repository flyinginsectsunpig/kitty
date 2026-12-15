import { expect, test } from "vitest";
import { failure, nextKey, type Saved } from "@/lib/saved";

const fresh = () => "fresh";
const failed = (error: string): Saved => ({ ok: false, error });

test("a lost reply keeps the key, so pressing again is a replay, not a second save", () => {
  expect(nextKey("k", "lost", fresh)).toBe("k");
});

test("a failure that may have gone through keeps the key", () => {
  expect(nextKey("k", failed("unexpected"), fresh)).toBe("k");
  expect(nextKey("k", failed("request_in_progress"), fresh)).toBe("k");
});

test("a refusal or a success gets a fresh key", () => {
  expect(nextKey("k", failed("validation_failed"), fresh)).toBe("fresh");
  expect(nextKey("k", { ok: true, data: null }, fresh)).toBe("fresh");
});

test("whatever code the ledger gave with a 5xx comes out as unexpected, so the key is kept", () => {
  for (const status of [500, 502, 503]) {
    const result = failure("validation_failed", status);
    expect(result).toEqual({ ok: false, error: "unexpected" });
    expect(nextKey("k", result, fresh)).toBe("k");
  }
  expect(failure("validation_failed", 422)).toEqual({ ok: false, error: "validation_failed" });
});
