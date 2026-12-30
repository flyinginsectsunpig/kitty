import { requireOptionalNativeModule } from "expo";

type KittyPushNative = {
  /** At once: no alert shows until the next `activate`, the tray is emptied, and the phone's token is owed a deletion. */
  block(): void;
  /** The phone's token may still be registered to someone who has signed out. */
  owesDeletion(): boolean;
  /** Deletes the phone's Firebase token. Rejects when Firebase can't be reached: the deletion stays owed. */
  deleteToken(): Promise<void>;
  /** Lets alerts sent to this token show, once the ledger has it. False while a deletion is owed. */
  activate(token: string): boolean;
  /** The tapped alert whose page isn't on show yet; null when there's none or it was for an earlier sign-in. */
  pendingTap(): { id: string; link: string } | null;
  /** Its page is on show: `pendingTap` never gives it again. */
  tapOpened(id: string): void;
  /** An alert was tapped while the app was running: `pendingTap` has it. */
  addListener(event: "onTap", listener: () => void): { remove(): void };
};

function load(): KittyPushNative | null {
  try {
    return requireOptionalNativeModule<KittyPushNative>("KittyPush");
  } catch {
    return null;
  }
}

/** Null on iOS and in a build without the module (Expo Go, a dev client built before it): push stays off there. */
export const kittyPush = load();
