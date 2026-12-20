import { HubConnectionBuilder, LogLevel } from "@microsoft/signalr";
import * as Network from "expo-network";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useAuth } from "../auth/AuthProvider";
import { config } from "../config";

/** The ledger's plan hub: members' bearer tokens only, one connection per screen. */
export const planHubUrl = () => `${config.apiUrl}/hubs/plans`;

export type LiveStatus = "connecting" | "live" | "offline";

/**
 * Keeps a group's plans live (phase 4). It connects to the plan hub with the signed-in member's own token, joins the
 * group and calls `onChange` with the board version each PlanChanged event announces for it, and with null once it has
 * (re)joined or the app comes back to the foreground, since events may have been missed. Events carry no plan data: the
 * screen re-reads through REST, which also settles whether this user can still see the group.
 *
 * SignalR's own reconnect is bounded. Once it gives up, or the hub refuses the join (not a member any more), nothing
 * retries on its own: it connects again when the app is foregrounded, the network comes back or `reconnect()` is called.
 * With `enabled` false (the list is gone) it doesn't connect.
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
    const set = (next: LiveStatus) => {
      if (stopped) return;
      current.current = next;
      setStatus(next);
    };
    const connection = new HubConnectionBuilder()
      .withUrl(planHubUrl(), { accessTokenFactory: () => getAccessToken(), withCredentials: false })
      .withAutomaticReconnect()
      .configureLogging(LogLevel.Warning)
      .build();

    const join = async () => {
      try {
        await connection.invoke("JoinGroup", groupId);
        set("live");
      } catch {
        set("offline"); // refused (no longer a member) or the hub went away mid-join
        void connection.stop().catch(() => undefined);
      }
      if (!stopped) changed.current(null); // catch up, and let REST settle whether this list is still theirs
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
      () => set("offline"), // no connection, or no token: the next trigger tries again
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
