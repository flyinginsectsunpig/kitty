import { exponent, supportedCurrencies } from "@kitty/money";
import * as ImagePicker from "expo-image-picker";
import { canReadSlips, recogniseSlip } from "../../modules/kitty-slip";
import { slipRows, slipTotal, type SlipRead, type SlipSource } from "./slipTotal";

/** A photo as taken or picked: no editing, EXIF or base64. The picker leaves its copy in the app's cache, for the reader. */
const OPTIONS: ImagePicker.ImagePickerOptions = {
  mediaTypes: ["images"], quality: 1, exif: false, base64: false, allowsEditing: false, allowsMultipleSelection: false,
};

/** A read is out on this phone: its picker, permission prompt or recogniser. */
let out = false;

/** This build can read a slip: false in one without the native reader, where the total is only ever typed. */
export const slipReading = canReadSlips;

/**
 * Phase 5: the total on a photo of the slip, read on the phone (slipTotal.ts), only once the shopper asks, from the
 * camera (asking for it first) or a photo they choose. Nothing is uploaded, logged or kept: the reader deletes the
 * picker's copy once it's read. One read at a time: an ask while one is out is cancelled straight away, opening nothing,
 * and never gets the other's photo, currency or answer. Throws when the photo can't be read at all.
 */
export async function readSlip(from: SlipSource, currency: string): Promise<SlipRead> {
  if (out) return { kind: "cancelled" };
  out = true;
  try {
    return await run(from, currency);
  } finally {
    out = false;
  }
}

async function run(from: SlipSource, currency: string): Promise<SlipRead> {
  if (!canReadSlips()) return { kind: "unsupported" };
  const digits = exponent(currency);
  if (from === "camera" && !(await ImagePicker.requestCameraPermissionsAsync()).granted) return { kind: "denied" };
  const picked = from === "camera" ? await ImagePicker.launchCameraAsync(OPTIONS) : await ImagePicker.launchImageLibraryAsync(OPTIONS);
  const asset = picked?.canceled ? null : picked?.assets?.[0];
  if (!asset) return { kind: "cancelled" };
  if (!asset.uri.startsWith("file://")) throw new Error("Only a photo on this phone can be read.");
  const fragments = await recogniseSlip(asset.uri);
  return slipTotal(slipRows(fragments), currency, digits, supportedCurrencies);
}
