import type { BalancesDto } from "@kitty/api-client";
import { expect, test } from "vitest";
import { sortedTransfers, transferKey, type Transfer } from "../src/group/transfers";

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
