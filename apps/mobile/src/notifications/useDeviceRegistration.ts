import * as Network from "expo-network";
import { useEffect } from "react";
import { AppState } from "react-native";
import { kittyPush } from "../../modules/kitty-push";
import { useAuth } from "../auth/AuthProvider";
import { useLedger } from "../ledger";
import { forgetDevice, forgetStaleDevices, registerDevice } from "./registerDevice";

/** The waits between tries that fail while the phone may be online. After the last, it takes a reconnect or a return to the app. */
const RETRY_WAITS_MS = [2_000, 10_000, 30_000];

/**
 * Registers this phone for whoever is signed in, until it works: at the start, when the connection comes back and when
 * the app returns to the foreground, one try at a time. Asks about notifications at most once. When their session ends
 * the tries stop and the phone is forgotten. After each try, and at the same moments until it works, the ledger is told to
 * forget the tokens they had here before.
 */
export function useDeviceRegistration() {
  const ledger = useLedger();
  const { beforeSignOut, userKey } = useAuth();
  // Again for each person (userKey), should someone sign in over another account.
  useEffect(() => {
    const registering = new AbortController();
    const { signal } = registering;
    let online: boolean | undefined; // until the phone says
    let ask = true;
    let registered = false;
    let running = false;
    let again = false; // something changed during a try: if it fails, the next one doesn't wait
    let retries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tidied = false; // the ledger has none of their earlier tokens
    let tidying = false;
    let tidyAgain = false;

    const tidy = async (): Promise<void> => {
      if (tidying) return void (tidyAgain = true);
      tidying = true;
      do {
        tidyAgain = false;
        tidied = !userKey || (await forgetStaleDevices(ledger, userKey, signal).catch(() => false));
      } while (tidyAgain && !signal.aborted);
      tidying = false;
    };
    const attempt = async (): Promise<void> => {
      running = true;
      again = false;
      const outcome = await registerDevice(ledger, signal, ask, userKey).catch(() => "failed" as const); // the app works without push
      running = false;
      if (signal.aborted) return;
      registered = outcome === "registered";
      if (outcome === "denied") ask = false;
      if (!kittyPush) return; // without kitty-push it never will be
      void tidy(); // in its own time: the new token doesn't wait for it
      if (registered) return;
      if (again) return attempt();
      if (outcome === "denied" || online === false) return;
      const wait = RETRY_WAITS_MS[retries++];
      if (wait !== undefined) timer = setTimeout(() => void attempt(), wait);
    };
    const tryNow = () => {
      if (signal.aborted) return;
      if (registered) return void (tidied || tidy());
      clearTimeout(timer);
      retries = 0;
      if (running) again = true;
      else void attempt();
    };
    void attempt();

    const network = kittyPush && Network.addNetworkStateListener((s) => {
      const was = online;
      online = s.isConnected !== false && s.isInternetReachable !== false;
      if (online && !was) tryNow(); // Android reports the same connection more than once
    });
    const foreground = kittyPush && AppState.addEventListener("change", (s) => s === "active" && tryNow());
    const stop = () => {
      registering.abort();
      clearTimeout(timer);
    };
    const forgetHook = beforeSignOut((usable) => {
      stop();
      return forgetDevice(ledger, usable, userKey);
    });
    return () => {
      stop();
      network?.remove();
      foreground?.remove();
      forgetHook();
    };
  }, [ledger, beforeSignOut, userKey]);
}
