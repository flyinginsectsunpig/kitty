import type { BalancesDto } from "@kitty/api-client";
import { expect, test } from "vitest";
import { payCards, sortedTransfers,transferKey, type Transfer } from "../src/group/transfers";

const t = (fromMemberId: string, toMemberId: string, amountMinor: number) => ({ fromMemberId, toMemberId, amountMinor });
const balances = {
  currencies: [
    { currency: "EUR", members: [], transfers: [t("lerato", "sam", 100), t("sam", "me", 200)] },
    { currency: "ZAR", members: [], transfers: [t("me", "sam", 300), t("sam", "me", 400)] },
  ],
  converted: null,
} as unknown as BalancesDto;

test("my payments come first, then ones owed to me, then everyone else's", () => {
  expect(sortedTransfers(balances, "me").map((x) => `${x.currency} ${x.amountMinor}`)).toEqual(["ZAR 300", "EUR 200", "ZAR 400", "EUR 100"]);
});

test("a card is a new one when the amount changes, or when the same payment comes round again", () => {
  const owing: Transfer = { ...t("me", "sam", 300), currency: "ZAR" };
  const key = transferKey(owing, 0);
  expect(transferKey({ ...owing }, 0)).toBe(key);
  expect(transferKey({ ...owing, amountMinor: 301 }, 0)).not.toBe(key);
  expect(transferKey({ ...owing, currency: "EUR" }, 0)).not.toBe(key);
  expect(transferKey({ ...owing, fromMemberId: "sam", toMemberId: "me" }, 0)).not.toBe(key);
  expect(transferKey(owing, 1)).not.toBe(key);
});

test("each payment keeps the version it was suggested at, and a new version alone doesn't make a new card", () => {
  const at = (suggestionVersion: string) =>
    ({ currencies: [{ currency: "ZAR", members: [], transfers: [{ ...t("me", "sam", 300), suggestionVersion }] }], converted: null }) as unknown as BalancesDto;
  const [before] = payCards(at("v1"), "me", []);
  const [after] = payCards(at("v2"), "me", []);
  expect([before!.transfer.suggestionVersion, after!.transfer.suggestionVersion]).toEqual(["v1", "v2"]);
  expect(after!.key).toBe(before!.key);
});

test("a refused payment is left out until newer balances arrive, then has a new card, never a stamped one", () => {
  const [first, ...others] = payCards(balances, "me", []);
  const refused = [{ transfer: first!.transfer, seen: balances }];
  expect(payCards(balances, "me", [], refused)).toEqual(others);

  const fresh = payCards({ ...balances }, "me", [], refused);
  expect(fresh.map((c) => c.transfer)).toEqual([first, ...others].map((c) => c!.transfer));
  expect(fresh[0]!.key).not.toBe(first!.key);
  expect(fresh.slice(1)).toEqual(others);
  expect(fresh.some((c) => c.stamped)).toBe(false);
});
