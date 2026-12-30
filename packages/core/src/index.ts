// Client logic shared by the web and mobile apps: no React, no DOM APIs beyond fetch types.
export * from "./table-state";
export * from "./live-connection";
export * from "./expense-form";
export * from "./receipt-upload";
export * from "./errors";
export * from "./settle";
export * from "./ids";
export * from "./redirects";
export * from "./activity";
export * from "./roulette";
export * from "./wrapped";
export * from "./fx";
export * from "./recurring";
export * from "./notifications";
export * from "./plain-entry";
export * from "./ask";
export * from "./amount";
export * from "./dates";
export * from "./face";
export * from "./icons";
export * from "./group/colour";
export * from "./group/days";
export * from "./group/hash";
export * from "./group/kind";
export * from "./group/standing";
export * from "./group/totals";
export * from "./group/transfers";
export * from "./bill/name";
export * from "./bill/scan";
export * from "./bill/stage";
export * from "./bill/tip";
export * from "./documents";
export * from "./planning";
export * from "./plan-form";
export * from "./plan-resources";
export * from "./plan-draft";
export * from "./start-plan";

/** The day money is dated on, as YYYY-MM-DD: South Africa's (UTC+2, no DST) wherever the device is, as the ledger does. */
export function accountingDay(now: Date = new Date()): string {
  return new Date(now.getTime() + 2 * 3_600_000).toISOString().slice(0, 10);
}
