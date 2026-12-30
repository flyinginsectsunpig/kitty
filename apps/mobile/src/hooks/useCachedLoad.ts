import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useAuth } from "../auth/AuthProvider";
import { dropCache, readCache, writeCache } from "../offline/cache";
import { useOffline } from "../offline/OfflineProvider";
import type { LedgerResult } from "./useAction";
import { useLoad, type Loaded } from "./useLoad";

/** The waits between tries that fail while the phone is online. After the last, it takes a reconnect or a return to the app. */
const RETRY_WAITS_MS = [2_000, 10_000, 30_000];

/**
 * Reloads a screen showing an offline copy (`stale`) until it isn't: when the connection comes back, when the app returns
 * to the foreground, and a few times after a try that failed, one at a time. Does nothing for a screen that's up to date.
 */
export function useRetryWhileStale(stale: boolean, reload: () => Promise<void>) {
  const { online } = useOffline();
  const latest = useRef(reload);
  latest.current = reload;
  const wasOnline = useRef(online);
  useEffect(() => {
    const cameBack = online && !wasOnline.current;
    wasOnline.current = online;
    if (!stale || !online) return;
    let live = true;
    let running = false;
    let retries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = async () => {
      running = true;
      await latest.current();
      running = false;
      if (live) wait();
    };
    const wait = () => {
      const ms = RETRY_WAITS_MS[retries++];
      if (ms !== undefined) timer = setTimeout(() => void attempt(), ms);
    };
    const tryNow = () => {
      clearTimeout(timer);
      retries = 0;
      if (!running) void attempt();
    };
    if (cameBack) tryNow();
    else wait(); // the load that failed was only just now
    const foreground = AppState.addEventListener("change", (s) => s === "active" && tryNow());
    return () => {
      live = false;
      clearTimeout(timer);
      foreground.remove();
    };
  }, [stale, online]);
}

/**
 * `useLoad` with an offline copy (phase 6a). Each successful load is saved on the phone under `name` for the signed-in
 * user. When a load fails for lack of a connection and a copy exists, the screen gets the copy and `offlineSince` (when
 * it was saved, shown as "Offline · last updated HH:MM"), and it reloads by itself until the ledger answers. A 404
 * deletes the copy: a group the person has left must not keep showing. It also reloads after a sync sent something, so
 * queued expenses appear once they're in the ledger.
 */
export function useCachedLoad<T>(name: string, load: () => Promise<LedgerResult<T>>, deps: readonly unknown[]): Loaded<T> & { offlineSince: number | null } {
  const { userKey, version } = useOffline();
  const { beforeSignOut, getAccessToken } = useAuth();
  const [offlineSince, setOfflineSince] = useState<number | null>(null);
  const latest = useRef(0); // a slow older load must not put the offline note over newer data
  // Signing out deletes the copies: a load still out, or a retry meanwhile, must not save one again.
  const signingOut = useRef(false);
  useEffect(() => {
    signingOut.current = false;
    return beforeSignOut(async () => void (signingOut.current = true));
  }, [beforeSignOut, getAccessToken]); // each session has its own getAccessToken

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
      if (signingOut.current || request !== latest.current) return result; // a newer load is on its way: it saves its own copy
      if (userKey && result.response.status === 404) {
        await dropCache(userKey, name);
        const groupId = /^(?:group|group-home):(.+)$/.exec(name)?.[1];
        if (groupId) await dropCache(userKey, (name.startsWith("group:") ? "group-home:" : "group:") + groupId);
      }
      else if (userKey && result.data !== undefined) await writeCache(userKey, name, result.data);
    } catch (e) {
      console.warn(`offline cache: couldn't save ${name}`, e); // a full disk mustn't break a good online load
    }
    // An error answer (a gateway's, as the connection returns) leaves the copy on show, so the note stays too.
    const answered = result.data !== undefined || result.response.status === 404;
    if (answered && request === latest.current) setOfflineSince(null);
    return result;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userKey, name, ...deps]);

  const state = useLoad(cachedLoad, [cachedLoad]);

  const firstVersion = useRef(version);
  const { reload } = state;
  useEffect(() => {
    if (version !== firstVersion.current) void reload();
  }, [version, reload]);
  useRetryWhileStale(offlineSince !== null, reload);

  return { ...state, offlineSince };
}
