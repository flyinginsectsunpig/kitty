import { requireOptionalNativeModule } from "expo";

type KittyMomentNative = {
  /** One light tap, as the phone's own haptic settings allow: nothing at all when they're off. */
  tap(): void;
};

/** Null in a build without the module (Expo Go, web, a dev client built before it): moments play without a tap. */
function load(): KittyMomentNative | null {
  try {
    return requireOptionalNativeModule<KittyMomentNative>("KittyMoment");
  } catch {
    return null;
  }
}

const native = load();

/** One light haptic for a moment the ledger confirmed. Never throws: a moment is a flourish, the save stands without it. */
export function lightTap(): void {
  try {
    native?.tap();
  } catch {
    // No tap rather than a broken screen.
  }
}
