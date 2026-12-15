import { formatMoney } from "@kitty/money";
import { scanStatusMessage, SLOW_SCAN_MS } from "../receipt-upload";
import type { TableSession } from "../table-state";
import { billTotal, tipBehind } from "./tip";

export type Stage = {
  line: string | null;
  button: { label: string; action: "scan" | "type" | "code" | "split"; off: boolean };
  /** "Scan again" beside the button. */
  scanAgain: boolean;
  /** The round button that's orange too. */
  lit: "scan" | "add" | "code" | null;
  /** Tapping a line fixes it (true) or takes it (false). */
  editing: boolean;
};

export const someoneTapped = (s: TableSession): boolean => s.items.some((i) => i.claimants.length > 0);

/** The line and the one orange button on the host's slip, worked out from the bill itself so opening it again agrees. */
export function hostStage(s: TableSession, now: { uploading: boolean; waitedMs: number; codeShown: boolean }): Stage {
  if (s.items.length === 0) {
    const empty = { scanAgain: false, editing: true };
    const type = { label: "Type it in", action: "type", off: false } as const;
    if (now.uploading || s.scan?.status === "parsing") {
      if (now.waitedMs >= SLOW_SCAN_MS) return { ...empty, line: "Still reading. You can type the items meanwhile.", button: type, lit: "add" };
      return { ...empty, line: "Reading the slip…", button: { label: "Scan the slip", action: "scan", off: true }, lit: "scan" };
    }
    if (s.scan?.status === "failed") return { ...empty, line: scanStatusMessage(s.scan, 0, 0, s.currency), button: type, scanAgain: true, lit: "add" };
    return { ...empty, line: null, button: { label: "Scan the slip", action: "scan", off: false }, lit: "scan" };
  }

  const tapped = someoneTapped(s);
  if (!now.codeShown && !tapped && s.guests.length === 0)
    return {
      line: "Does it match the paper slip? Tap a line to fix it.",
      button: { label: "Looks right, show the code", action: "code", off: false },
      scanAgain: false,
      lit: "code",
      editing: true,
    };

  const taken = s.items.filter((i) => i.claimants.length > 0).length;
  return {
    line: !tapped ? "Nobody has tapped anything yet." : taken === s.items.length ? "Everything has been taken" : `${taken} of ${s.items.length} items taken`,
    button: { label: `Split ${formatMoney(billTotal(s), s.currency)}`, action: "split", off: !tapped || tipBehind(s) },
    scanAgain: false,
    lit: null,
    editing: false,
  };
}
