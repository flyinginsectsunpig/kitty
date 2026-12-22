import { HubConnectionBuilder, HubConnectionState, LogLevel, type ILogger } from "@microsoft/signalr";
import * as Network from "expo-network";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useAuth } from "../auth/AuthProvider";
import { config } from "../config";

/** The ledger's plan hub: members' bearer tokens only, one connection per screen. */
export const planHubUrl = () => `${config.apiUrl}/hubs/plans`;

export type LiveStatus = "connecting" | "live" | "offline";

/** How SignalR reports a start, join or reconnect that stop() cut short ("Failed to start the HttpConnection before stop() was called."). */
const CANCELLED = /stop\(\) was called|stopped during negotiation|stopped before the hub handshake|AbortError|An abort occurred|Invocation canceled/i;

/**
 * SignalR's console logging from warnings up, as its own logger writes it, for one connection. Leaving the screen stops the
 * connection wherever it is, and SignalR reports a start or join cut short as an error: once `stopping` says this hook
 * stopped it, only those reports are let go. Every other warning or error, before or after, is logged as it was.
 */
function hubLogger(stopping: () => boolean): ILogger {
  return {
    log(level, message) {
      if (level < LogLevel.Warning || level >= LogLevel.None) return;
      if (stopping() && CANCELLED.test(message)) return;
      const line = `[${new Date().toISOString()}] ${LogLevel[level]}: ${message}`;
      if (level >= LogLevel.Error) console.error(line);
      else console.warn(line);
    },
  };
}

/**
 * Keeps a group's plans live (phase 4). It connects to the plan hub with the signed-in member's own token, joins the
 * group and calls `onChange` with the board version each PlanChanged event announces for it, and with null once it has
 * (re)joined or the app comes back to the foreground, since events may have been missed. Events carry no plan data: the
 * screen re-reads through REST, which also settles whether this user can still see the group.
 *
 * SignalR's own reconnect is bounded. Once it gives up, or the hub refuses the join (not a member any more), nothing
 * retries on its own: it connects again when the app is foregrounded, the network comes back or `reconnect()` is called.
 * A join lost with the connection leaves it to SignalR's reconnect, which joins again; only the latest join's answer
 * counts. With `enabled` false (the list is gone) it doesn't connect. Leaving stops the connection at once, even while
 * it's still starting, and nothing from it reaches `onChange` after.
 */
export function useLivePlan(groupId: string, onChange: (version: number | null) => void, enabled = true) {
  const { getAccessToken } = useAuth();
  const [status, setStatus] = useState<LiveStatus>("connecting");
  const [attempt, setAttempt] = useState(0);
  const changed = useRef(onChange);
  const current = useRef(status);
  useEffect(() => {
    changed.current = onChange;
    current.current = status;
  });

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let joins = 0;
    const set = (next: LiveStatus) => {
      if (stopped) return;
      current.current = next;
      setStatus(next);
    };
    const connection = new HubConnectionBuilder()
      .withUrl(planHubUrl(), { accessTokenFactory: () => getAccessToken(), withCredentials: false })
      .withAutomaticReconnect()
      .configureLogging(hubLogger(() => stopped))
      .build();

    const join = async () => {
      const mine = ++joins;
      const latest = () => !stopped && mine === joins; // a newer join, or leaving, outranks this one's answer
      try {
        await connection.invoke("JoinGroup", groupId);
        if (!latest()) return;
        set("live");
      } catch {
        if (!latest()) return;
        // Lost with the connection: SignalR's reconnect joins again, or its close says offline.
        if (connection.state !== HubConnectionState.Connected) return;
        set("offline"); // refused: no longer a member
        void connection.stop().catch(() => undefined);
      }
      changed.current(null); // catch up, and let REST settle whether this list is still theirs
    };

    connection.on("PlanChanged", (e: { groupId?: unknown; version?: unknown } | undefined) => {
      if (stopped || typeof e?.groupId !== "string" || e.groupId.toLowerCase() !== groupId.toLowerCase()) return;
      changed.current(typeof e.version === "number" ? e.version : null);
    });
    connection.onreconnected(() => void (stopped ? undefined : join()));
    connection.onclose(() => set("offline"));

    set("connecting");
    connection.start().then(
      () => (stopped ? undefined : join()),
      () => set("offline"), // no connection, or no token (SignalR logs why): the next trigger tries again
    );
    return () => {
      stopped = true;
      void connection.stop().catch(() => undefined);
    };
  }, [enabled, groupId, getAccessToken, attempt]);

  useEffect(() => {
    if (!enabled) return;
    const wake = () => (current.current === "offline" ? setAttempt((a) => a + 1) : changed.current(null));
    const foreground = AppState.addEventListener("change", (s) => s === "active" && wake());
    const network = Network.addNetworkStateListener((s) => s.isConnected !== false && s.isInternetReachable !== false && wake());
    return () => {
      foreground.remove();
      network.remove();
    };
  }, [enabled]);

  const reconnect = useCallback(() => setAttempt((a) => a + 1), []);
  return { status, reconnect };
}
