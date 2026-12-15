import type { TableSession } from "../table-state";

export type TipChoice = { kind: "percent"; basisPoints: number } | { kind: "amount"; minor: number };
type Charge = TableSession["charges"][number];

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
export const itemsTotal = (s: TableSession): number => sum(s.items.map((i) => i.lineTotalMinor));
/** Items plus every charge. */
export const billTotal = (s: TableSession): number => itemsTotal(s) + sum(s.charges.map((c) => c.amountMinor));
/** The tip on the bill as saved, 0 without one. */
export const tipOn = (s: TableSession): number => sum(s.charges.filter((c) => c.kind === "tip").map((c) => c.amountMinor));

/** A percentage is of the items only, rounded down. */
export function tipMinor(choice: TipChoice, items: number): number {
  return choice.kind === "amount" ? choice.minor : Number((BigInt(items) * BigInt(choice.basisPoints)) / 10_000n);
}

/** The bill's charges with this tip in place of the old one. Service, delivery and the rest stay exactly as they are. */
export function withTip(charges: Charge[], minor: number, id: string): Charge[] {
  const others = charges.filter((c) => c.kind !== "tip");
  return minor > 0 ? [...others, { id, kind: "tip", amountMinor: minor }] : others;
}

// The server stores only the amount, so what the host picked is remembered here, per bill, until the app closes.
const choices = new Map<string, TipChoice>();
export const tipMemory = {
  get: (id: string): TipChoice | null => choices.get(id) ?? null,
  set: (id: string, choice: TipChoice): void => void choices.set(id, choice),
  forget: (id: string): void => void choices.delete(id),
};

/** The tip the host picked isn't what the bill has: the items changed, or saving it failed. */
export function tipBehind(s: TableSession): boolean {
  const choice = tipMemory.get(s.id);
  return choice !== null && tipMinor(choice, itemsTotal(s)) !== tipOn(s);
}
