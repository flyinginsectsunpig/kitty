import { coinTotals } from "@kitty/core";
import { useCachedLoad } from "../hooks/useCachedLoad";
import { useLedger } from "../ledger";

/**
 * My groups as Home, the Me tab and the limit screen read them: one offline-cached load under "groups", between friends
 * only (no personal spending). `main` is the coin's main currency, but until `ready` it's only coinTotals' answer for no
 * groups: nothing may be saved in it or shown as it before then.
 */
export function useGroupBalances() {
  const ledger = useLedger();
  const groups = useCachedLoad("groups", () => ledger.GET("/groups"), [ledger]);
  const list = groups.data ?? null; // an answer that carried no data isn't loaded either
  return { groups, main: coinTotals(list ?? []).main, ready: list !== null };
}
