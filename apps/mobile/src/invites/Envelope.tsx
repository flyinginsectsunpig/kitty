import { useEffect, useRef, type ReactNode } from "react";
import { Animated, Easing, View } from "react-native";
import Svg, { Circle, G, Path, Rect } from "react-native-svg";
import { PawPaths } from "../components/Icon";
import { useReduceMotion } from "../hooks/useReduceMotion";
import { makeStyles, radius, space } from "../theme";

const PAPER = "#fff1dc";
const FLAP = "#fcd9a8";
const EDGE = "#d99a4e";
const WIDTH = 290;
const IN = 105; // how far down the letter starts, inside the envelope

/**
 * An envelope with a paw print seal: closed, or with its letter out. The letter slides out once, when it comes. Paper is
 * paper: it keeps its light colours in dark mode, so what's written on the letter has to be dark.
 */
export function Envelope({ letter }: { letter?: ReactNode }) {
  const styles = useStyles();
  const reduce = useReduceMotion();
  const opened = letter != null;
  const out = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!opened) return;
    if (reduce) return out.setValue(1);
    const slide = Animated.timing(out, { toValue: 1, duration: 700, delay: 250, easing: Easing.out(Easing.back(1.1)), useNativeDriver: true });
    slide.start();
    return () => slide.stop();
  }, [opened, reduce, out]);

  if (!opened)
    return (
      <Svg testID="envelope" width={200} height={121} viewBox="0 74 290 176" accessible={false}>
        <Rect x={8} y={80} width={274} height={162} rx={12} fill={PAPER} stroke={EDGE} strokeWidth={4} />
        <Path d="M10 86L145 178L280 86" fill={FLAP} stroke={EDGE} strokeWidth={4} strokeLinejoin="round" />
        <Seal y={172} />
      </Svg>
    );
  return (
    <View testID="envelope" style={styles.open}>
      <Svg style={styles.paper} width={WIDTH} height={250} viewBox="0 0 290 250" accessible={false}>
        <Path d="M8 92L145 6L282 92V242H8Z" fill={FLAP} stroke={EDGE} strokeWidth={4} strokeLinejoin="round" />
      </Svg>
      <Animated.View testID="letter" style={[styles.letter, { transform: [{ translateY: out.interpolate({ inputRange: [0, 1], outputRange: [IN, 0] }) }] }]}>{letter}</Animated.View>
      <Svg style={styles.paper} pointerEvents="none" width={WIDTH} height={250} viewBox="0 0 290 250" accessible={false}>
        <Path d="M8 92L145 186L282 92V230q0 12 -12 12H20q-12 0 -12 -12Z" fill={PAPER} stroke={EDGE} strokeWidth={4} strokeLinejoin="round" />
        <Path d="M12 238L112 164M278 238L178 164" stroke={EDGE} strokeWidth={3} />
        <Seal y={184} />
      </Svg>
    </View>
  );
}

function Seal({ y }: { y: number }) {
  return (
    <>
      <Circle cx={145} cy={y} r={27} fill="#dc2626" stroke="#991b1b" strokeWidth={3} />
      <G transform={`translate(128 ${y - 18}) scale(1.42)`}>
        <PawPaths color="#fecaca" />
      </G>
    </>
  );
}

const useStyles = makeStyles(() => ({
  open: { width: WIDTH, height: 330 },
  paper: { position: "absolute", left: 0, bottom: 0 },
  letter: { position: "absolute", left: space.xl, right: space.xl, bottom: 66, height: 214, paddingTop: space.xl, paddingHorizontal: space.md, alignItems: "center", backgroundColor: "#fffdf7", borderRadius: radius.field, elevation: 3 },
}));
