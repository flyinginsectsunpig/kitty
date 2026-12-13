import { friendlyDay } from "../lib/day-month";

export type Day<T> = { day: string; title: string; items: T[] };

/** Splits a list that's already in date order into days ("Today", "Yesterday", "20 Nov"), keeping its order. */
export function byDay<T>(items: readonly T[], dayOf: (item: T) => string, today: string): Day<T>[] {
  const days: Day<T>[] = [];
  for (const item of items) {
    const day = dayOf(item);
    const last = days[days.length - 1];
    if (last?.day === day) last.items.push(item);
    else days.push({ day, title: friendlyDay(day, today), items: [item] });
  }
  return days;
}
