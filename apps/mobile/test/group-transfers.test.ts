import type { BalancesDto } from "@kitty/api-client";
import { sortedTransfers, transferKey, type Transfer } from "../src/groups/transfers";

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
  const key = transferKey(owing, {});
  expect(transferKey({ ...owing }, {})).toBe(key);
  expect(transferKey({ ...owing, amountMinor: 301 }, {})).not.toBe(key);
  expect(transferKey({ ...owing, currency: "EUR" }, {})).not.toBe(key);
  expect(transferKey({ ...owing, fromMemberId: "sam", toMemberId: "me" }, {})).not.toBe(key);
  expect(transferKey(owing, { [key]: 1 })).not.toBe(key);
  expect(transferKey(owing, { "another one": 1 })).toBe(key);
});
