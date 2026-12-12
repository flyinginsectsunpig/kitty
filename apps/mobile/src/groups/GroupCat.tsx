import { View } from "react-native";
import { artHeight, CatArt, type CatLayer } from "../mascot/CatArt";
import { art } from "../mascot/art.generated";
import type { StandingKind } from "./standing";

export type CatKind = "tail" | "palm" | "box" | "asleep";

/** What the cat does about it: hides when I owe, holds out a paw when I'm owed, sits in an empty box, or sleeps. */
export const catFor: Record<StandingKind, CatKind> = { owe: "tail", mixed: "tail", owed: "palm", square: "asleep", allSquare: "asleep", nothing: "box" };

/** Each pose's layers, back to front; its scale (px per art unit); and how much of its lower end the card hides. */
const POSES: Record<CatKind, { layers: CatLayer[]; scale: number; hidden: number; right: number }> = {
  tail: { layers: ["tail"], scale: 56, hidden: 74, right: 30 },
  palm: { layers: ["palm"], scale: 56, hidden: 78, right: 40 },
  box: { layers: ["boxBack", "boxHead", "boxFront"], scale: 52, hidden: 42, right: 22 },
  asleep: { layers: ["asleepBack", "asleepEar", "asleepFront"], scale: 33, hidden: 6, right: 24 },
};

const unitsWide = (layer: CatLayer) => Number(art[layer].viewBox.split(" ")[2]);

/** How much of the band's width the cat takes, so the words can keep clear of it. */
export function catRoom(kind: CatKind): number {
  const p = POSES[kind];
  return unitsWide(p.layers[0]!) * p.scale + p.right;
}

/**
 * The cat for a situation, standing behind the card at the band's lower edge. Decoration: the words say it all.
 * `lift` is how far the card reaches up over the band.
 */
export function GroupCat({ kind, lift }: { kind: CatKind; lift: number }) {
  const p = POSES[kind];
  const width = unitsWide(p.layers[0]!) * p.scale;
  const height = artHeight(art[p.layers[0]!], width);
  return (
    <View testID={`cat-${kind}`} pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={{ position: "absolute", right: p.right, bottom: lift - p.hidden, width, height }}>
      {p.layers.map((layer) => (
        <View key={layer} style={{ position: "absolute" }}>
          <CatArt layer={layer} width={width} />
        </View>
      ))}
    </View>
  );
}
