/** "Good morning, Sam": morning from 05:00, afternoon from 12:00, evening from 18:00 until 04:59. First name only. */
export function greeting(now: Date, displayName: string): string {
  const h = now.getHours();
  const part = h >= 5 && h < 12 ? "morning" : h >= 12 && h < 18 ? "afternoon" : "evening";
  const first = displayName.trim().split(/\s+/)[0] ?? "";
  return `Good ${part}, ${first}`;
}
