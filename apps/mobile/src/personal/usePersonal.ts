import { coinTotals } from "../home/totals";
import { useCachedLoad } from "../hooks/useCachedLoad";
import { useLedger } from "../ledger";
import { localToday } from "../lib/day-month";

/**
 * The Personal tab's data: this period's bills and pay (kept for offline like the groups list), plus the main
 * currency bills and pay are entered in. `ready` is false until the groups have loaded, because until then the main
 * currency isn't known and nothing should be saved in a guessed one.
 */
export function usePersonal() {
  const ledger = useLedger();
  const groups = useCachedLoad("groups", () => ledger.GET("/groups"), [ledger]);
  const personal = useCachedLoad("personal", () => ledger.GET("/me/personal", { params: { query: { today: localToday() } } }), [ledger]);
  return { groups, personal, main: coinTotals(groups.data ?? []).main, ready: groups.data !== null };
}
