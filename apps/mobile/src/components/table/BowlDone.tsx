import { ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useGroup } from "../../group/GroupContext";
import { useBand } from "../../groups/colour";
import { CatArt } from "../../mascot/CatArt";
import { font, makeStyles, space } from "../../theme";
import { Button } from "../Button";

/** The end of a bill: the cat at its bowl, what that means for you, and the one way on. */
export function BowlDone({ title, children, action, onAction }: { title: string; children: string; action: string; onAction: () => void }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { group } = useGroup();
  return (
    <ScrollView
      style={{ backgroundColor: useBand(group.id).band }}
      contentContainerStyle={[styles.page, { paddingTop: insets.top + space.xl, paddingBottom: insets.bottom + space.xl }]}
    >
      <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <CatArt layer="bowl" width={210} />
      </View>
      <View style={styles.words} accessible accessibilityRole="header" accessibilityLiveRegion="polite">
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.text}>{children}</Text>
      </View>
      <View style={styles.action}>
        <Button title={action} onPress={onAction} />
      </View>
    </ScrollView>
  );
}

const useStyles = makeStyles((c) => ({
  page: { flexGrow: 1, alignItems: "center", justifyContent: "center", gap: space.xl, paddingHorizontal: space.xl },
  words: { alignItems: "center", gap: space.sm },
  title: { fontSize: 28, fontWeight: "700", color: c.text, textAlign: "center" },
  text: { fontSize: font.base, lineHeight: 23, color: c.muted, textAlign: "center" },
  action: { alignSelf: "stretch" },
}));
