import { useCallback, useEffect, useRef, useState } from "react";
import { dropCache, readCache, writeCache } from "../offline/cache";
import { useOffline } from "../offline/OfflineProvider";
import type { LedgerResult } from "./useAction";
import { useLoad, type Loaded } from "./useLoad";

/**
 * `useLoad` with an offline copy (phase 6a). Each successful load is saved on the phone under `name` for the signed-in
 * user. When a load fails for lack of a connection and a copy exists, the screen gets the copy and `offlineSince` (when
 * it was saved, shown as "Offline · last updated HH:MM"). A 404 deletes the copy: a group the person has left must not
 * keep showing. It also reloads after a sync sent something, so queued expenses appear once they're in the ledger.
 */
export function useCachedLoad<T>(name: string, load: () => Promise<LedgerResult<T>>, deps: readonly unknown[]): Loaded<T> & { offlineSince: number | null } {
  const { userKey, version } = useOffline();
  const [offlineSince, setOfflineSince] = useState<number | null>(null);
  const latest = useRef(0); // a slow older load must not put the offline note over newer data

  const cachedLoad = useCallback(async (): Promise<LedgerResult<T>> => {
    const request = ++latest.current;
    let result: LedgerResult<T>;
    try {
      result = await load();
    } catch (e) {
      const copy = userKey ? await readCache<T>(userKey, name) : null;
      if (!copy) throw e; // no copy: the usual connection error
      if (request === latest.current) setOfflineSince(copy.savedAt);
      return { data: copy.data, response: new Response(null, { status: 200 }) };
    }
    try {
      if (request !== latest.current) return result; // a newer load is on its way: it saves its own copy
      if (userKey && result.response.status === 404) {
        await dropCache(userKey, name);
        const groupId = /^(?:group|group-home):(.+)$/.exec(name)?.[1];
        if (groupId) await dropCache(userKey, (name.startsWith("group:") ? "group-home:" : "group:") + groupId);
      }
      else if (userKey && result.data !== undefined) await writeCache(userKey, name, result.data);
    } catch (e) {
      console.warn(`offline cache: couldn't save ${name}`, e); // a full disk mustn't break a good online load
    }
    if (request === latest.current) setOfflineSince(null);
    return result;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userKey, name, ...deps]);

  const state = useLoad(cachedLoad, [cachedLoad]);

  const firstVersion = useRef(version);
  const { reload } = state;
  useEffect(() => {
    if (version !== firstVersion.current) void reload();
  }, [version, reload]);

  return { ...state, offlineSince };
}
