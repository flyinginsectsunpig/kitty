import { SCAN_PRIVACY_NOTE } from "@kitty/core";
import { Text, View, type DimensionValue } from "react-native";
import { font, makeStyles, space } from "../../theme";
import { TextLink } from "../TextLink";

const WAITING: DimensionValue[] = ["100%", "66%", "100%"];
const READING: DimensionValue[] = ["100%", "66%", "100%", "80%", "58%"];

/** A slip with nothing on it yet: grey lines, and the ways to fill it in. */
export function EmptySlip({ reading, off, typing, onType, onChoose, onEvenly }: {
  reading: boolean;
  off: boolean;
  /** The orange button already says "Type it in". */
  typing: boolean;
  onType: () => void;
  onChoose: () => void;
  onEvenly: () => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.slip}>
      <View style={styles.ghosts} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        {(reading ? READING : WAITING).map((width, i) => (
          <View key={i} style={[styles.ghost, { width }]} />
        ))}
      </View>
      {!reading && (
        <>
          <Text style={styles.prompt}>Take a photo of the slip and Kitty fills this in.</Text>
          <View style={styles.links}>
            {!typing && <TextLink title="Type it in" disabled={off} onPress={onType} />}
            <TextLink title="Choose a photo" disabled={off} onPress={onChoose} />
          </View>
          <View style={styles.evenly}>
            <Text style={styles.same}>Everyone had about the same?</Text>
            <TextLink title="Split it evenly" onPress={onEvenly} />
          </View>
        </>
      )}
      <Text style={styles.privacy}>{SCAN_PRIVACY_NOTE}</Text>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  slip: { paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.sm, gap: space.md },
  ghosts: { gap: space.lg },
  ghost: { height: 12, borderRadius: 6, backgroundColor: c.subtle },
  prompt: { fontSize: font.base, color: c.text, textAlign: "center", marginTop: space.sm },
  links: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", columnGap: space.xl },
  evenly: { alignItems: "center" },
  same: { fontSize: font.sm, color: c.muted, textAlign: "center" },
  privacy: { fontSize: 12, color: c.muted },
}));
