/** Kitty Wrapped's share card (phase 6c): what the card route will draw, and how often one caller may ask. */

export type Card = { title: string; dates: string; facts: string[] };

const MAX_TITLE = 60;
const MAX_DATES = 40;
const MAX_FACT = 80;
const MAX_FACTS = 3;
export const MAX_BODY_BYTES = 2048;

/**
 * What the card's built-in font can draw: plain stand-ins for dashes and the ellipsis, and nothing outside Latin-1.
 * Anything else (emoji, other scripts) would make next/og fetch fonts or emoji from Google and a CDN at render time,
 * sending them the text, from a route anyone can call, so it's left out instead.
 */
const drawable = (s: string) =>
  s
    .replace(/[–—]/g, "-")
    .replace(/…/g, "...")
    .replace(/[^ -~ -ÿ]/g, "")
    .replace(/[  ]{2,}/g, " ")
    .trim();

const text = (value: unknown, max: number): string | null => {
  if (typeof value !== "string") return null;
  const t = value.trim();
  if (t.length < 1 || t.length > max) return null; // measured as sent: the swap may add two characters
  return drawable(t) || null;
};

/** The card, trimmed, or null when anything is missing, too long or the wrong shape. */
export function parseCard(body: unknown): Card | null {
  if (!body || typeof body !== "object") return null;
  const { title, dates, facts } = body as Record<string, unknown>;
  const t = text(title, MAX_TITLE);
  const d = text(dates, MAX_DATES);
  if (!t || !d || !Array.isArray(facts) || facts.length < 1 || facts.length > MAX_FACTS) return null;
  const f = facts.map((x) => text(x, MAX_FACT));
  return f.every((x): x is string => x !== null) ? { title: t, dates: d, facts: f } : null;
}

const PER_MINUTE = 30;
const WINDOW_MS = 60_000;
const MAX_KEYS = 10_000;

/** Refuses a body that declares itself too big, before reading any of it. */
export function declaredTooBig(contentLength: string | null): boolean {
  const n = contentLength === null ? NaN : Number(contentLength);
  return Number.isFinite(n) && n > MAX_BODY_BYTES;
}

/**
 * The limiter's key for an address: an IPv6 address counts as its /64 network (one home or phone gets a whole /64, so
 * per-address limits there are no limit at all); IPv4 and "unknown" as they are.
 */
export function limiterKey(ip: string): string {
  if (!ip.includes(":")) return ip;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip); // an IPv4 address in IPv6 form
  if (mapped) return mapped[1]!;
  const [head, tail = ""] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right] : left;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "").toLowerCase()).join(":")}::/64`;
}

/**
 * A fixed one-minute window per key: at most 30 cards a minute. The table is bounded: past its size, expired windows
 * go first, then ones still under the limit, oldest first, so a caller being held back never gets a fresh start.
 */
export function cardLimiter(): (key: string, now: number) => boolean {
  const windows = new Map<string, { start: number; count: number }>();
  const makeRoom = (now: number) => {
    for (const [k, w] of windows) if (now - w.start >= WINDOW_MS) windows.delete(k);
    for (const [k, w] of windows) {
      if (windows.size < MAX_KEYS) break;
      if (w.count < PER_MINUTE) windows.delete(k);
    }
  };
  return (key, now) => {
    const w = windows.get(key);
    if (!w || now - w.start >= WINDOW_MS) {
      if (!w && windows.size >= MAX_KEYS) makeRoom(now);
      windows.set(key, { start: now, count: 1 });
      return true;
    }
    if (w.count >= PER_MINUTE) return false;
    w.count++;
    return true;
  };
}
