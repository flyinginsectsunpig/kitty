import { requireOptionalNativeModule } from "expo";

/** A piece of text found on the slip: its words, and its box as fractions of the upright photo from the top left. */
export type SlipFragment = { text: string; x: number; y: number; w: number; h: number };

type KittySlipNative = {
  /**
   * Recognises the text on a photo in the app's own cache, on the phone, then deletes that photo. Refuses anything
   * else: another scheme, a file outside the cache, one too big to be a photo, or an image it can't decode.
   */
  recognise(uri: string): Promise<SlipFragment[]>;
};

/** Null in a build without the module (Expo Go, web, a dev client built before it): the total is typed instead. */
function load(): KittySlipNative | null {
  try {
    return requireOptionalNativeModule<KittySlipNative>("KittySlip");
  } catch {
    return null;
  }
}

const native = load();

/** This build can read a slip on the phone. */
export function canReadSlips(): boolean {
  return native !== null;
}

/** The text on the picked photo `uri` (a file:// in the app's cache), which is deleted once read. */
export function recogniseSlip(uri: string): Promise<SlipFragment[]> {
  if (!native) return Promise.reject(new Error("This build can't read slips."));
  return native.recognise(uri);
}
