// Random ids without remote modules (k6's own crypto).
import crypto from "k6/crypto";

export function randomHex(bytes) {
  return crypto.hexEncode(crypto.randomBytes(bytes));
}

/** RFC 4122 version 4 UUID: the ids Kitty's clients generate for new groups, expenses and settlements. */
export function uuid() {
  const h = randomHex(16).split("");
  h[12] = "4";
  h[16] = "89ab"[parseInt(h[16], 16) & 3];
  const s = h.join("");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}
