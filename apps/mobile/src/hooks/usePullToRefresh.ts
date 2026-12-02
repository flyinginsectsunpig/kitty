import { useCallback, useState } from "react";

/**
 * Pull to refresh's spinner, shown only while a pull's own refresh runs. Reloads the screen starts by itself (on
 * returning to it, switching tabs) stay quiet, so moving between tabs doesn't flash a spinner.
 */
export function usePullToRefresh(refresh: () => Promise<unknown>): { refreshing: boolean; onRefresh: () => void } {
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = useCallback(() => {
    setRefreshing(true);
    void refresh()
      .catch(() => {}) // the screen shows its own load error
      .finally(() => setRefreshing(false));
  }, [refresh]);
  return { refreshing, onRefresh };
}
