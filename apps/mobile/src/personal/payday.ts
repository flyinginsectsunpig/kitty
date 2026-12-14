/** "1st", "22nd", "11th". */
export const ordinal = (n: number): string => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;

/** When pay comes, in a sentence: a month without that day pays on its last one. */
export const paydayLine = (day: number): string => (day > 28 ? `Paid on the ${ordinal(day)}, or the last day in shorter months.` : `Paid on the ${ordinal(day)} of every month.`);
