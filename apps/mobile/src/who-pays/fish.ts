/** What a fish is drawn in: its body and its outline. The same in light and dark mode, under dark words. */
export type FishColour = { fill: string; line: string };

export const FISH_COLOURS: { you: FishColour; others: readonly FishColour[] } = {
  you: { fill: "#fed7aa", line: "#c2410c" },
  others: [
    { fill: "#bae6fd", line: "#0369a1" }, // blue
    { fill: "#e9d5ff", line: "#7e22ce" }, // violet
    { fill: "#bbf7d0", line: "#15803d" }, // green
    { fill: "#fbcfe8", line: "#be185d" }, // pink
    { fill: "#99f6e4", line: "#0f766e" }, // teal
  ],
};
/** Someone who's been left out. */
export const OUT: FishColour = { fill: "#d6d3d1", line: "#a8a29e" };

/** `index` counts the other people, in the group's order. */
export const fishColour = (index: number, isMe: boolean): FishColour => (isMe ? FISH_COLOURS.you : FISH_COLOURS.others[index % FISH_COLOURS.others.length]!);

export function fishLayout(people: number): { perRow: 2 | 3; small: boolean; scrolls: boolean } {
  const small = people > 6;
  return { perRow: small ? 3 : 2, small, scrolls: people > 12 };
}

const GAP = 4; // between two fish side by side
const SIZES = {
  big: { width: 148, height: 50, row: 62, dip: 8 },
  small: { width: 112, height: 48, row: 56, dip: 6 },
};

/** Where each fish's middle goes on a `width` wide screen, from the top of the fish, and how tall they all are together. */
export function fishSpots(people: number, width: number) {
  const { perRow, small } = fishLayout(people);
  const size = SIZES[small ? "small" : "big"];
  const cell = width / perRow;
  const rows = Math.ceil(people / perRow);
  const spots = Array.from({ length: people }, (_, i) => {
    const row = Math.floor(i / perRow);
    const column = i % perRow;
    const inRow = Math.min(perRow, people - row * perRow);
    return {
      x: width / 2 + (column - (inRow - 1) / 2) * cell,
      y: size.height / 2 + row * size.row + (column % 2) * size.dip,
    };
  });
  return { spots, fish: { width: Math.min(size.width, cell - GAP), height: size.height }, row: size.row, height: rows * size.row + size.dip };
}
