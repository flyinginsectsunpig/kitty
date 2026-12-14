import type { ColorValue } from "react-native";
import Svg, { Ellipse, Path } from "react-native-svg";

/** Small outline icons, 24 px, drawn here rather than pulling in an icon library (like TabIcon). */
const ICONS = {
  // what an expense was for
  food: "M7 3v6a2.5 2.5 0 0 0 5 0V3M9.5 3v18M17 21v-7M17 14c-2 0-2.5-2-2.5-5S15.5 3 17 3z",
  groceries: "M3 4h2.5l2 11h10l2-8H6.5M9 19.5h.01M16 19.5h.01",
  transport: "M5 16v2.5M19 16v2.5M4 16h16v-4l-2-5.5H6L4 12zM4 12h16M7.5 14h.01M16.5 14h.01",
  accommodation: "M3 19V6M3 16h18v3M21 16v-3a3 3 0 0 0-3-3h-7v6M7 12.5h.01",
  utilities: "M13 3 5.5 13.5H12L11 21l7.5-10.5H12z",
  rent: "M4 11l8-7 8 7M6 9.5V20h12V9.5M10 20v-5.5h4V20",
  entertainment: "M4 7h16v3.2a1.8 1.8 0 0 0 0 3.6V17H4v-3.2a1.8 1.8 0 0 0 0-3.6zM14 7.5v1.2M14 11.4v1.2M14 15.3v1.2",
  shopping: "M6 8h12l1 12H5zM9 8V7a3 3 0 0 1 6 0v1",
  other: "M4 4h7.5l8.5 8.5-7.5 7.5L4 11.5zM8.3 8.3h.01",
  // things to do
  table: "M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6",
  dice: "M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM8.5 8.5h.01M15.5 8.5h.01M12 12h.01M8.5 15.5h.01M15.5 15.5h.01",
  gift: "M4 9h16v4H4zM6 13v7h12v-7M12 9v11M12 9C9 9 7.5 7.8 7.5 6.2S9.5 4 10.5 5.2 12 9 12 9zM12 9c3 0 4.5-1.2 4.5-2.8S14.5 4 13.5 5.2 12 9 12 9z",
  calendar: "M5 6h14v14H5zM5 10h14M9 4v4M15 4v4",
  check: "M5 12.5l4.5 4.5L19 7.5",
  copy: "M9 9h10v11H9zM15 9V4H5v11h4",
  pen: "M4 20l1-4L16 5l3 3L8 19zM14 7l3 3",
  plus: "M12 5v14M5 12h14",
  back: "M19 12H5M11 6l-6 6 6 6",
  close: "M6 6l12 12M18 6 6 18",
  chevron: "M9 6l6 6-6 6",
  down: "M6 9l6 6 6-6",
  camera: "M4 8h3.5L9 5.5h6L16.5 8H20v11H4zM12 10.5a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  qr: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2M20 14v2M14 20h2M18 18h2v2",
  arrow: "M4 12h15M13 6l6 6-6 6",
  repeat: "M5 11V9.5A3.5 3.5 0 0 1 8.5 6H19M16 3l3 3-3 3M19 13v1.5a3.5 3.5 0 0 1-3.5 3.5H5M8 21l-3-3 3-3",
  person: "M12 4.5a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5",
  house: "M4 11l8-7 8 7M6 9.5V20h12V9.5",
  bell: "M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15zM10 21h4",
  limit: "M12 4a8 8 0 1 0 8 8M12 8v4l3 2",
  pay: "M3 7h18v10H3zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  signOut: "M14 5H5v14h9M10 12h10M17 9l3 3-3 3",
  minus: "M5 12h14",
  paste: "M9 5H6v15h12V5h-3M9 3.5h6v3H9z",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1",
} as const;

export type IconName = keyof typeof ICONS | "paw";

export function Icon({ name, color, size = 22 }: { name: IconName; color: ColorValue; size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
      {name === "paw" ? (
        <PawPaths color={color} />
      ) : (
        <Path d={ICONS[name]} fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
      )}
    </Svg>
  );
}

/** A paw print in a 24 × 24 space, for drawing inside another Svg. */
export function PawPaths({ color }: { color: ColorValue }) {
  return (
    <>
      <Ellipse cx={5} cy={11} rx={2} ry={2.7} fill={color} />
      <Ellipse cx={9.3} cy={6.5} rx={2.2} ry={3} fill={color} />
      <Ellipse cx={14.7} cy={6.5} rx={2.2} ry={3} fill={color} />
      <Ellipse cx={19} cy={11} rx={2} ry={2.7} fill={color} />
      <Path d="M12 11.5c3 0 5.5 3 5.5 5.5 0 2-1.7 2.7-3.2 2.2-1.5-.5-3.1-.5-4.6 0-1.5.5-3.2-.2-3.2-2.2 0-2.5 2.5-5.5 5.5-5.5z" fill={color} />
    </>
  );
}

/** The icon for an expense's category; one the app doesn't know gets the plain tag. */
export function categoryIcon(category: string): IconName {
  const known = ["food", "groceries", "transport", "accommodation", "utilities", "rent", "entertainment", "shopping"] as const;
  return known.find((c) => c === category) ?? "other";
}
