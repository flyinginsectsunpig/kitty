"use client";

import { HubConnectionBuilder, LogLevel } from "@microsoft/signalr";
import { useCallback, useEffect, useReducer } from "react";
import { hasEnded, keepLive, type LiveHub, initialTableState, needsRefresh, retryDelayMs, type Schedule, snapshotTimeoutMs, startRead, tableReducer, type TableSession } from "@kitty/core";
import { fetchListenToken, fetchTableState } from "@/lib/table-client";

const schedule: Schedule = (fn, ms) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};

/**
 * Keeps a table screen live. It listens on the ledger's hub with a read-only token for this one bill and
 * re-fetches whenever the server announces a change, after any reconnect, when the phone wakes up or comes
 * back online, and every few seconds while the page is visible, connected or not (events may have been missed).
 * Connecting and re-fetching both retry with back-off, also when an answer takes too long, and never give up while
 * the bill is open; once it is confirmed or cancelled it stops listening. `closed` is set once this viewer can no
 * longer see the bill.
 */
export function useTableSession(initial: TableSession, hubUrl: string, groupId: string | null) {
  const [state, dispatch] = useReducer(tableReducer, initial, initialTableState);
  const sessionId = initial.id;
  const ended = hasEnded(state);

  useEffect(() => {
    if (ended) return;
    const isWatching = () => document.visibilityState === "visible";
    const stopLive = keepLive({
      fetchToken: (signal) => fetchListenToken(sessionId, groupId, fetch, signal),
      createHub: (token) => signalRHub(hubUrl, token, sessionId),
      onChanged: (e) => dispatch({ type: "changed", version: e.version, status: e.status }),
      onResync: (why) => dispatch({ type: why === "joined" ? "joined" : "reconnected" }),
      onInterrupted: () => dispatch({ type: "interrupted" }),
      isWatching,
      schedule,
    });

    const refreshWhenBack = () => {
      if (isWatching()) dispatch({ type: "reconnected" });
    };
    document.addEventListener("visibilitychange", refreshWhenBack);
    window.addEventListener("online", refreshWhenBack);

    return () => {
      stopLive();
      document.removeEventListener("visibilitychange", refreshWhenBack);
      window.removeEventListener("online", refreshWhenBack);
    };
  }, [hubUrl, sessionId, groupId, ended]);

  const refreshNeeded = needsRefresh(state);
  const { attempt, joins, timeouts } = state;
  const heldVersion = state.session.version;
  useEffect(() => {
    if (!refreshNeeded) return;
    let cancelRead: (() => void) | null = null;
    const cancelStart = schedule(
      () => {
        cancelRead = startRead(
          (signal) => fetchTableState(sessionId, groupId, fetch, signal),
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
  }, [refreshNeeded, heldVersion, attempt, joins, timeouts, sessionId, groupId]);

  /** Show the bill returned by the viewer's own action straight away. */
  const apply = useCallback((session: TableSession | null) => {
    if (session) dispatch({ type: "loaded", session });
  }, []);

  return { session: state.session, closed: state.closed, apply };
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
