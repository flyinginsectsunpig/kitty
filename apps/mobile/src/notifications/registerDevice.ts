import type { LedgerClient } from "@kitty/api-client";
import * as ExpoNotifications from "expo-notifications";
import { kittyPush } from "../../modules/kitty-push";
import { dropDevice, knownDevices, rememberDevice } from "./pendingDevices";

type NotificationsApi = Pick<
  typeof ExpoNotifications,
  | "AndroidImportance"
  | "setNotificationChannelAsync"
  | "getPermissionsAsync"
  | "requestPermissionsAsync"
  | "getDevicePushTokenAsync"
  | "unregisterForNotificationsAsync"
>;

/** The Android channel Kitty's notifications arrive on (also the manifest's default, in app.config.ts, and kitty-push's). */
export const CHANNEL_ID = "default";

// The phone has one token, whoever is signed in. Reading and deleting it run one at a time, app-wide, in the order they
// were asked for: a slow delete for the last person finishes before the next person's token is read, never after.
let phone: Promise<unknown> = Promise.resolve();
function inTurn<T>(step: () => Promise<T>): Promise<T> {
  const next = phone.then(step);
  phone = next.catch(() => {});
  return next;
}

/**
 * Asks to send notifications, gives the ledger this phone's Firebase token, then lets that token's alerts show.
 * "unavailable": there's no token to use, because the app was built without Firebase config (or isn't on Android), or
 * because the last person's couldn't be deleted yet. "stopped": `signal` aborted (they signed out) first. Throws when the
 * ledger can't be reached. `ask` false: only looks whether notifications are allowed (they've been asked already).
 * `user`: whose session `ledger` is, to keep the token for forgetStaleDevices.
 */
export async function registerDevice(
  ledger: LedgerClient,
  signal?: AbortSignal,
  ask = true,
  user: string | null = null,
  n: NotificationsApi = ExpoNotifications,
): Promise<"registered" | "denied" | "unavailable" | "stopped"> {
  // Android 13+ only asks once a channel exists.
  await n.setNotificationChannelAsync(CHANNEL_ID, { name: "Kitty", importance: n.AndroidImportance.DEFAULT });
  let permission = await n.getPermissionsAsync();
  if (signal?.aborted) return "stopped";
  if (!permission.granted && ask && permission.canAskAgain) permission = await n.requestPermissionsAsync();
  if (!permission.granted) return "denied";

  const token = await inTurn(async () => {
    if (signal?.aborted || !kittyPush) return null;
    await deleteIfOwed();
    return kittyPush.owesDeletion() ? null : phoneToken(n);
  });
  if (token && user) await rememberDevice(user, token); // stopped or not: an earlier run of the app may have registered it
  if (signal?.aborted) return "stopped";
  if (!token) return "unavailable";
  const { error, response } = await ledger.POST("/me/devices", { body: { token, platform: "android" }, signal });
  if (error !== undefined || !response.ok) throw new Error(`Couldn't register this phone (${response.status}).`);
  if (signal?.aborted) return "stopped"; // answered as they signed out: their alerts stay blocked
  return kittyPush?.activate(token) ? "registered" : "unavailable";
}

/**
 * Stops this phone getting the signed-in person's notifications: tells the ledger and deletes the phone's token, so even
 * when the ledger can't be told pulse forgets it at the next push. The next sign-in gets a new one. Once `usable` aborts
 * the session is over: the ledger isn't asked any more, and only the phone's token goes. A token that couldn't be deleted
 * is still owed (deleteOwedToken); its alerts are blocked already (blockPush). A ledger that couldn't be told is told at
 * `user`'s next sign-in here (forgetStaleDevices).
 */
export async function forgetDevice(
  ledger: LedgerClient,
  usable?: AbortSignal,
  user: string | null = null,
  n: NotificationsApi = ExpoNotifications,
): Promise<void> {
  let told: Promise<unknown> = Promise.resolve();
  await inTurn(async () => {
    const token = usable?.aborted ? null : await phoneToken(n); // with or without permission: it may have been switched off since
    if (token && !usable?.aborted)
      told = tellForgotten(ledger, token, usable)
        .catch(() => false)
        .then(async (forgotten) => {
          if (user) await (forgotten ? dropDevice(user, token) : rememberDevice(user, token));
        });
    // Doesn't wait for the ledger, which may never answer.
    await (kittyPush ? kittyPush.deleteToken() : n.unregisterForNotificationsAsync()).catch(() => {});
  });
  await told;
}

/**
 * Tells the ledger to forget the tokens `user` had on this phone before its present one: a session the server ended
 * couldn't. True when none are left. False or a throw: some are, for the next try. `ledger` has to be `user`'s own
 * session, and nothing more is sent once `signal` aborts.
 */
export async function forgetStaleDevices(
  ledger: LedgerClient,
  user: string,
  signal: AbortSignal,
  n: NotificationsApi = ExpoNotifications,
): Promise<boolean> {
  const known = await knownDevices(user);
  if (known.length === 0) return true;
  // Read after `known`, so a token in there that isn't this one is older, never newer. One owed a deletion isn't stale yet.
  const current = await inTurn(async () => (signal.aborted || !kittyPush || kittyPush.owesDeletion() ? null : phoneToken(n)));
  if (!current) return false;
  let left = false;
  for (const token of known) {
    if (token === current) continue;
    if (signal.aborted) return false;
    if (await tellForgotten(ledger, token, signal)) await dropDevice(user, token);
    else left = true;
  }
  return !left;
}

async function tellForgotten(ledger: LedgerClient, token: string, signal?: AbortSignal): Promise<boolean> {
  const { response } = await ledger.POST("/me/devices/forget", { body: { token }, signal });
  return response.ok;
}

/** Deletes the phone's token if an earlier sign-out couldn't. Never rejects: it stays owed, for the next try. */
export function deleteOwedToken(): Promise<void> {
  return inTurn(deleteIfOwed);
}

async function deleteIfOwed(): Promise<void> {
  if (kittyPush?.owesDeletion()) await kittyPush.deleteToken().catch(() => {});
}

async function phoneToken(n: NotificationsApi): Promise<string | null> {
  try {
    const t = await n.getDevicePushTokenAsync();
    return t.type === "android" && typeof t.data === "string" ? t.data : null;
  } catch {
    return null; // no google-services.json in this build
  }
}
