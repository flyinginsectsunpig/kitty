import { StyleSheet, Text, View } from "react-native";
import Svg from "react-native-svg";
import { art } from "../mascot/art.generated";
import { ArtPaths, FISH, FISH_LINE } from "../mascot/CatArt";
import { fonts, SNUG } from "../theme";
import { OUT, type FishColour } from "./fish";

const BOX = { x: -2.35, y: -3.25, width: 4.9, height: 1.66 }; // just the fish, in the drawing's own units

/** The colours to draw a fish in, for `ArtPaths`. */
export const inColour = ({ fill, line }: FishColour) => ({ [FISH]: fill, [FISH_LINE]: line });

/** A fish with someone's name on it, and their chance when there is one. */
export function NamedFish({ name, chance, colour, out = false, small, width, height }: {
  name: string;
  chance?: string;
  colour: FishColour;
  out?: boolean;
  small: boolean;
  width: number;
  height: number;
}) {
  const tint = inColour(out ? OUT : colour);
  return (
    <View style={[styles.fish, { width, height }]}>
      <Svg width={width} height={(width * BOX.height) / BOX.width} viewBox={`${BOX.x} ${BOX.y} ${BOX.width} ${BOX.height}`} accessible={false}>
        <ArtPaths layer={art.fishTail} tint={tint} />
        <ArtPaths layer={art.fishBody} tint={tint} />
      </Svg>
      <View style={styles.words}>
        <Text numberOfLines={1} maxFontSizeMultiplier={SNUG} style={[styles.name, small && styles.smallName, out && styles.out]}>
          {name}
        </Text>
        {chance !== undefined && (
          <Text maxFontSizeMultiplier={SNUG} style={[styles.chance, small && styles.smallChance]}>
            {chance}
          </Text>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fish: { justifyContent: "center" },
  words: { position: "absolute", left: "17%", right: "25%", top: 0, bottom: 0, alignItems: "center", justifyContent: "center" },
  name: { fontFamily: fonts.bold, fontSize: 15, lineHeight: 18, color: "#1c1917" },
  smallName: { fontSize: 12, lineHeight: 14 },
  out: { color: "#57534e" },
  chance: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 15, color: "#44403c", fontVariant: ["tabular-nums"] },
  smallChance: { fontSize: 11, lineHeight: 13 },
});
