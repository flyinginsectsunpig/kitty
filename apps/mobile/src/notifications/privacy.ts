import * as Network from "expo-network";
import { useEffect } from "react";
import { AppState } from "react-native";
import { kittyPush } from "../../modules/kitty-push";
import type { AuthStatus } from "../auth/AuthProvider";
import { deleteOwedToken } from "./registerDevice";

/**
 * A session has ended: from this call on the phone shows none of its alerts, even with the app killed, and the ones in
 * the tray are gone. Needs no network, and never throws (it must not stop a sign-out).
 */
export function blockPush(): void {
  try {
    kittyPush?.block();
  } catch (e) {
    console.warn("push: couldn't block this phone's alerts", e);
  }
}

/**
 * Deletes a token a sign-out couldn't (no connection, or the app was killed): at the start, when the session changes,
 * when the connection comes back and when the app returns to the foreground.
 */
export function useOwedTokenDeletion(status: AuthStatus) {
  useEffect(() => {
    if (status === "loading") return;
    void deleteOwedToken();
    const network = Network.addNetworkStateListener((s) => {
      if (s.isConnected !== false && s.isInternetReachable !== false) void deleteOwedToken();
    });
    const foreground = AppState.addEventListener("change", (s) => s === "active" && void deleteOwedToken());
    return () => {
      network.remove();
      foreground.remove();
    };
  }, [status]);
}
