import { exponent, toDecimalString } from "@kitty/money";

/** An amount as it's written in a box to type in: "100,00", with the comma the rest of the app shows. */
export const inBox = (minor: number, currency: string): string => toDecimalString(minor, exponent(currency)).replace(".", ",");
