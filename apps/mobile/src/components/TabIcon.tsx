import type { ColorValue } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";

/** The tab bar's three icons, drawn here rather than pulling in an icon library. Outline style, 24 px, in `color`. */
export function TabIcon({ name, color, size = 24 }: { name: "home" | "groups" | "personal" | "me"; color: ColorValue; size?: number }) {
  const line = { stroke: color, strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, fill: "none" };
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
      {name === "home" && <Path d="M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z" {...line} />}
      {name === "groups" && (
        <>
          <Circle cx={9} cy={8.5} r={3.2} {...line} />
          <Path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5" {...line} />
          <Path d="M15.5 5.6a3.2 3.2 0 0 1 0 5.8M17 14.3c1.9.6 3.1 2.2 3.5 4.7" {...line} />
        </>
      )}
      {name === "personal" && (
        <>
          <Path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H17a1 1 0 0 1 1 1v2" {...line} />
          <Path d="M4 7.5V17a2 2 0 0 0 2 2h13a1 1 0 0 0 1-1v-3" {...line} />
          <Path d="M4 7.5A2.5 2.5 0 0 0 6.5 10H19a1 1 0 0 1 1 1v4h-4a2 2 0 0 1 0-4h4" {...line} />
        </>
      )}
      {name === "me" && (
        <>
          <Circle cx={12} cy={8.5} r={3.6} {...line} />
          <Path d="M5 20c.8-3.8 3.6-6 7-6s6.2 2.2 7 6" {...line} />
        </>
      )}
    </Svg>
  );
}
