import type { TableSession } from "../table-state";
import { formatMoney } from "@kitty/money";
import { someoneTapped } from "./stage";

/** On a slip that already has items, a newer photo is only a note. (An empty slip's own line says it.) */
export function scanNote(s: TableSession, uploading: boolean): string | null {
  return s.items.length > 0 && (uploading || s.scan?.status === "parsing") ? "Reading the new photo…" : null;
}

/** What to ask about a photo that was read while the bill already had something on it. */
export function scanQuestion(s: TableSession, answeredScanId: string | null): string | null {
  const scan = s.scan;
  if (scan?.status !== "parsed" || !scan.suggestedItems || scan.id === answeredScanId) return null;
  const n = scan.suggestedItems.length;
  const total = scan.suggestedItems.reduce((sum, i) => sum + i.lineTotalMinor, 0) + (scan.suggestedCharges ?? []).reduce((sum, c) => sum + c.amountMinor, 0);
  const ask = `Kitty read ${n} ${n === 1 ? "item" : "items"} (${formatMoney(total, s.currency)}). Use them${s.items.length > 0 ? " instead" : ""}?`;
  return someoneTapped(s) ? `${ask} Everyone will have to tap again.` : ask;
}
