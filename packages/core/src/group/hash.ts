/** A small, stable number from a string: the same text always picks the same colour. */
export function hashOf(text: string): number {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return h;
}
