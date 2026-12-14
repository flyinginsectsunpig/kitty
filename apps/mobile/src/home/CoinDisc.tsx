import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { useColors } from "../theme";

/** A coin: a card-coloured disc with a rim, and the ring on it filled to `fraction` in the colour `ring`. */
export function CoinDisc({ size, fraction, ring, rim = 6, children }: { size: number; fraction: number; ring: string; rim?: number; children: ReactNode }) {
  const c = useColors();
  const r = size / 2 - rim / 2;
  const around = 2 * Math.PI * r;
  const filled = Math.min(1, Math.max(0, fraction));
  return (
    <View style={[styles.coin, { width: size, height: size }]}>
      <Svg width={size} height={size} style={StyleSheet.absoluteFill} accessible={false}>
        <Circle cx={size / 2} cy={size / 2} r={r} fill={c.card} stroke={c.border} strokeWidth={rim} />
        {filled > 0 && (
          <Circle
            testID="coin-ring"
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={ring}
            strokeWidth={rim}
            strokeLinecap="round"
            strokeDasharray={`${around * filled} ${around}`}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        )}
      </Svg>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({ coin: { alignItems: "center", justifyContent: "center" } });
