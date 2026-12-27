import type { BalancesDto } from "@kitty/api-client";
import { expect, test } from "vitest";
import { convertedLine } from "@/lib/converted";
import { evenPercent, keepTyped } from "@/lib/level";

const cur = (currency: string, net: number) => ({ currency, members: [{ memberId: "me", netMinor: net }], transfers: net ? [{ fromMemberId: "me", toMemberId: "x", amountMinor: 1 }] : [] });
const b = (currencies: ReturnType<typeof cur>[], excludedCount = 0) =>
  ({ currencies, converted: { currency: "ZAR", members: [{ memberId: "me", netMinor: -5000 }], excludedCount } }) as unknown as BalancesDto;

test("the line shows only when another currency is open or an older expense has no rate", () => {
  expect(convertedLine(b([cur("ZAR", -5000)]), "ZAR", "me")).toBeNull();
  expect(convertedLine(b([cur("ZAR", -5000), cur("EUR", 0)]), "ZAR", "me")).toBeNull();
  expect(convertedLine(b([cur("ZAR", -3000), cur("EUR", -100)]), "ZAR", "me")?.replace(/\s/g, " ")).toBe("About ZAR in total: you owe about R 50,00.");
  expect(convertedLine(b([cur("ZAR", -5000)], 2), "ZAR", "me")?.replace(/\s/g, " ")).toBe("About ZAR in total: you owe about R 50,00. 2 older expenses have no rate yet.");
  expect(convertedLine({ currencies: [cur("EUR", -1)], converted: null } as unknown as BalancesDto, "ZAR", "me")).toBeNull();
});

test("typed shares stay when they are still amounts in the new currency, else all go", () => {
  expect(keepTyped({ a: 3000, b: 7000 }, "ZAR", "USD")).toEqual({ a: 3000, b: 7000 });
  expect(keepTyped({ a: 3000 }, "ZAR", "JPY")).toEqual({});
  expect(keepTyped({ a: 300 }, "JPY", "ZAR")).toEqual({ a: 30000 });
});

test("the even percent split adds up to 100", () => {
  expect(evenPercent(["a", "b", "c"])).toEqual({ a: "33,34", b: "33,33", c: "33,33" });
});
