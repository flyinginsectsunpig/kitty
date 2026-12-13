import { exponent } from "@kitty/money";

/** How far − and + move the owing limit, to suit its size: 100 from 1 000, 10 from 100, otherwise 1, in any currency. */
export function limitStep(minor: number, currency: string): number {
  const one = 10 ** exponent(currency);
  if (minor >= 1000 * one) return 100 * one;
  return minor >= 100 * one ? 10 * one : one;
}

/** The limit after one press of + or −. − stops at one step, and never raises a smaller amount that was typed in. */
export function stepped(minor: number, by: 1 | -1, currency: string): number {
  const step = limitStep(minor, currency);
  return by > 0 ? minor + step : Math.max(Math.min(minor, step), minor - step);
}
