const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-11-18" → "18 Nov" (no Intl: the same text as the web app). Anything else shows as given. */
export function dayMonth(iso: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(iso);
  const month = m ? MONTHS[Number(m[1]) - 1] : undefined;
  return m && month ? `${Number(m[2])} ${month}` : iso;
}

/** This phone's date as "YYYY-MM-DD" (local time, not UTC: an expense from 01:00 belongs to today). */
export function localToday(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** This phone's clock: "09:05". */
export const clockTime = (at: Date) => `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;

/** "Today", "Yesterday", "18 Nov" this year, "18 Nov 2025" otherwise. Anything else shows as given. */
export function friendlyDay(iso: string, today: string): string {
  const m = /^(\d{4})-\d{2}-\d{2}$/.exec(iso);
  if (!m) return iso;
  if (iso === today) return "Today";
  const [y, mo, d] = today.split("-").map(Number) as [number, number, number];
  if (iso === localToday(new Date(y, mo - 1, d - 1))) return "Yesterday";
  return m[1] === today.slice(0, 4) ? dayMonth(iso) : `${dayMonth(iso)} ${m[1]}`;
}
