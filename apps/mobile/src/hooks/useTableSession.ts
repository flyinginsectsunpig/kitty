import { connectionStatus, hasEnded, initialTableState, keepLive, needsRefresh, retryDelayMs, SLOW_READ_MS, snapshotTimeoutMs, startRead, tableReducer, type LiveHub, type Schedule, type TableSession } from "@kitty/core";
import { HubConnectionBuilder, LogLevel } from "@microsoft/signalr";
import * as Network from "expo-network";
import { useCallback, useEffect, useReducer, useState } from "react";
import { AppState } from "react-native";
import { config } from "../config";
import { useLedger } from "../ledger";

const schedule: Schedule = (fn, ms) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};

/**
 * Keeps a table screen live, as web's hook does: it listens on the ledger's hub with a read-only token for this one
 * bill and re-fetches whenever the server announces a change, after a reconnect, when the app comes back to the
 * foreground, when the network returns, and every few seconds while the app is in front, connected or not (events may
 * have been missed). Connecting and re-fetching retry with back-off, also when an answer takes too long, and never give
 * up while the bill is open. Once the bill is confirmed or cancelled nothing more can change, so it stops listening
 * (battery). With `live` false (a bill not created yet) it never connects or fetches.
 * `connection` is what the screen says about all this; null for a bill that has ended or isn't created yet.
 */
export function useTableSession(initial: TableSession, groupId: string, live = true) {
  const ledger = useLedger();
  const [state, dispatch] = useReducer(tableReducer, initial, initialTableState);
  const sessionId = initial.id;
  const ended = hasEnded(state);

  const fetchState = useCallback(async (signal: AbortSignal): Promise<TableSession | null> => {
    const r = await (ledger.snapshots ?? ledger).GET("/groups/{groupId}/table-sessions/{sessionId}", { params: { path: { groupId, sessionId } }, signal });
    if (r.response.status === 404) return null;
    if (!r.data) throw new Error(`Table refresh failed (${r.response.status}).`);
    return r.data;
  }, [ledger, groupId, sessionId]);

  const fetchToken = useCallback(async (signal: AbortSignal): Promise<string | null> => {
    const r = await ledger.GET("/groups/{groupId}/table-sessions/{sessionId}/listen-token", { params: { path: { groupId, sessionId } }, signal });
    if (r.response.status === 404) return null;
    if (!r.data) throw new Error(`Listen token failed (${r.response.status}).`);
    return r.data.token;
  }, [ledger, groupId, sessionId]);

  useEffect(() => {
    if (ended || !live) return;
    const resync = () => dispatch({ type: "reconnected" });
    const stopLive = keepLive({
      fetchToken,
      createHub: (token) => signalRHub(config.hubUrl, token, sessionId),
      onChanged: (e) => dispatch({ type: "changed", version: e.version, status: e.status }),
      onResync: (why) => (why === "joined" ? dispatch({ type: "joined" }) : resync()),
      onInterrupted: () => dispatch({ type: "interrupted" }),
      isWatching: () => AppState.currentState === "active",
      schedule,
    });
    const foreground = AppState.addEventListener("change", (s) => s === "active" && resync());
    const online = Network.addNetworkStateListener((s) => s.isConnected && resync());
    return () => {
      stopLive();
      foreground.remove();
      online.remove();
    };
  }, [ended, live, fetchToken, sessionId]);

  const refreshNeeded = live && needsRefresh(state);
  const { attempt, joins, timeouts } = state;
  const heldVersion = state.session.version;
  useEffect(() => {
    if (!refreshNeeded) return;
    let cancelRead: (() => void) | null = null;
    const cancelStart = schedule(
      () => {
        cancelRead = startRead(
          fetchState,
          schedule,
          (session) => dispatch(session ? { type: "loaded", session, joins } : { type: "gone" }),
          (_, timedOut) => dispatch({ type: "failed", timedOut }),
          snapshotTimeoutMs(timeouts),
        );
      },
      attempt === 0 ? 0 : retryDelayMs(attempt - 1),
    );
    return () => {
      cancelStart();
      cancelRead?.();
    };
    // heldVersion: after loading one version, run again if a newer one has already been announced.
    // joins: a read that was on its way when we joined may be too old, so it makes way for a new one.
    // timeouts: only ever changes along with one of the others, so it starts no read of its own.
  }, [refreshNeeded, heldVersion, attempt, joins, timeouts, fetchState]);

  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!refreshNeeded) return;
    const cancel = schedule(() => setSlow(true), SLOW_READ_MS);
    return () => {
      cancel();
      setSlow(false);
    };
  }, [refreshNeeded]);

  /** Show the viewer's own change now: re-fetch (the claim endpoints return no bill). */
  const refresh = useCallback(() => dispatch({ type: "reconnected" }), []);
  const apply = useCallback((session: TableSession | null) => session && dispatch({ type: "loaded", session }), []);

  return { session: state.session, closed: state.closed, connection: live ? connectionStatus(state, refreshNeeded && slow) : null, refresh, apply };
}

/** A SignalR connection to the table hub, opened with one bill's listen token. */
function signalRHub(hubUrl: string, token: string, sessionId: string): LiveHub {
  const connection = new HubConnectionBuilder()
    .withUrl(`${hubUrl}?listen_token=${encodeURIComponent(token)}`, { withCredentials: false })
    .withAutomaticReconnect({ nextRetryDelayInMilliseconds: (context) => retryDelayMs(context.previousRetryCount) })
    .configureLogging(LogLevel.Warning)
    .build();
  return {
    start: () => connection.start(),
    stop: () => connection.stop(),
    joinSession: () => connection.invoke("JoinSession", sessionId),
    onChanged: (cb) => connection.on("SessionChanged", cb),
    onReconnecting: (cb) => connection.onreconnecting(() => cb()),
    onReconnected: (cb) => connection.onreconnected(() => cb()),
    onClosed: (cb) => connection.onclose(() => cb()),
  };
}
