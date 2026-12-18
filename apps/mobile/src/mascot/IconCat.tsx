import { View } from "react-native";
import { isSupported } from "@kitty/money";
import Svg, { G, Text as SvgText } from "react-native-svg";
import { art } from "@kitty/core/art";
import { ArtPaths, artHeight } from "./CatArt";

function coinMark(currency?: string) {
  if (!currency || !isSupported(currency)) return null;
  // Android can return US$ even with narrowSymbol. Keep the decorative coin legible.
  if (currency === "USD") return "$";
  return new Intl.NumberFormat("en-ZA", { style: "currency", currency, currencyDisplay: "narrowSymbol" })
    .formatToParts(0).find((part) => part.type === "currency")?.value ?? currency;
}

// The foreground draws the gold disc, five paw-print shapes, then the hugging limbs.
const { viewBox, paths, coin } = art.iconFront;
const disc = { viewBox, paths: paths.slice(0, 2) };
const limbs = { viewBox, paths: paths.slice(7) };

export function IconCat({ width, currency }: { width: number; currency?: string }) {
  const mark = coinMark(currency);
  const size = mark && mark.length > 1 ? Math.min(1.3, 2.75 / mark.length) : 1.78;
  const height = artHeight(art.iconBack, width);
  return (
    <View testID="icon-cat" style={{ width, height }} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <Svg width={width} height={height} viewBox={art.iconBack.viewBox} accessible={false}>
        <ArtPaths layer={art.iconBack} />
        {mark ? (
          <>
            <ArtPaths layer={disc} />
            {/* Use a larger local coordinate system to avoid Android rounding glyph widths at tiny font sizes. */}
            <G transform={`translate(${coin.cx} ${coin.cy}) scale(0.01)`}>
              <SvgText testID="coin-mark" x={0} y={size * 36} textAnchor="middle"
                fontWeight="bold" fontSize={size * 100} fill="#894000">
                {mark}
              </SvgText>
            </G>
            <ArtPaths layer={limbs} />
          </>
        ) : <ArtPaths layer={art.iconFront} />}
      </Svg>
    </View>
  );
}
