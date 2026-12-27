const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** A name for a bill nobody had to type: "Sunday lunch", by the phone's own clock. Until 04:00 it's still last night. */
export function mealName(now: Date): string {
  const hour = now.getHours();
  if (hour < 4) return `${DAYS[(now.getDay() + 6) % 7]} dinner`;
  return `${DAYS[now.getDay()]} ${hour < 11 ? "breakfast" : hour < 16 ? "lunch" : "dinner"}`;
}
