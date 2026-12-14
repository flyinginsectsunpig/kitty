import { StyleSheet, Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { fonts } from "../theme";
import { art } from "./art.generated";
import { ArtPaths, artHeight } from "./CatArt";

const RIM = 0.19; // the coin's edge, in the drawing's own units

/** The cat from the app's icon, hugging its coin. The coin is the icon's, so it's white in dark mode too. */
export function IconCat({ width }: { width: number }) {
  const { viewBox, coin } = art.iconBack;
  const [left, top, across] = viewBox.split(" ").map(Number) as [number, number, number];
  const k = width / across;
  const height = artHeight(art.iconBack, width);
  const size = 2 * coin.r * k;
  const svg = { width, height, viewBox, accessible: false };
  return (
    <View testID="icon-cat" style={{ width, height }} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <Svg {...svg}>
        <ArtPaths layer={art.iconBack} />
        <Circle cx={coin.cx} cy={coin.cy} r={coin.r - RIM / 2} fill="#ffffff" stroke="#e7e5e4" strokeWidth={RIM} />
      </Svg>
      <View style={[styles.coin, { left: (coin.cx - coin.r - left) * k, top: (coin.cy - coin.r - top) * k, width: size, height: size }]}>
        <Text allowFontScaling={false} style={[styles.letter, { fontSize: size * 0.48 }]}>
          R
        </Text>
      </View>
      <Svg {...svg} style={styles.over}>
        <ArtPaths layer={art.iconFront} />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  coin: { position: "absolute", alignItems: "center", justifyContent: "center" },
  letter: { fontFamily: fonts.bold, color: "#c2410c", includeFontPadding: false },
  over: { position: "absolute", left: 0, top: 0 },
});
