import { ICONS, type IconName } from "@kitty/core";
import type { ColorValue } from "react-native";
import Svg, { Ellipse, Path } from "react-native-svg";

export { categoryIcon, type IconName } from "@kitty/core";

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
