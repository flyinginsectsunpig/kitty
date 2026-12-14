import type { NotificationSettingsDto } from "@kitty/api-client";
import { NOTIFICATION_ROWS } from "@kitty/core";

/** How someone's notifications are set, for the Me tab. With an unverified address no email goes out, so those count as off. */
export function newsSummary(s: NotificationSettingsDto): "Phone and email" | "Phone only" | "Email only" | "Some on" | "Off" {
  const phone = NOTIFICATION_ROWS.map((r) => s[r.push]);
  const email = NOTIFICATION_ROWS.map((r) => s.emailAvailable && s[r.email]);
  const all = (switches: boolean[]) => switches.every(Boolean);
  const none = (switches: boolean[]) => !switches.some(Boolean);
  if (all(phone) && all(email)) return "Phone and email";
  if (all(phone) && none(email)) return "Phone only";
  if (none(phone) && all(email)) return "Email only";
  return none(phone) && none(email) ? "Off" : "Some on";
}
