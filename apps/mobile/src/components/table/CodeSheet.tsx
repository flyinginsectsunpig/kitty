import type { TableSession } from "@kitty/core";
import { Share, Text, View } from "react-native";
import QRCode from "react-native-qrcode-svg";
import { tableLink } from "../../table/link";
import { font, makeStyles, space } from "../../theme";
import { Avatar } from "../Avatar";
import { Button } from "../Button";
import { CopyButton } from "../CopyButton";
import { Sheet } from "../Sheet";
import { TextLink } from "../TextLink";

/** The code friends scan, and who has. It updates by itself. */
export function CodeSheet({ session, groupId, open, onClose }: { session: TableSession; groupId: string; open: boolean; onClose: () => void }) {
  const styles = useStyles();
  const link = tableLink(session.id, groupId);
  const names = whoIsIn(session);
  return (
    <Sheet title="Scan this and tap what you had" open={open} onClose={onClose} footer={<Button title="Back to the slip" onPress={onClose} />}>
      <View style={styles.qr} accessible accessibilityLabel="QR code to join this bill">
        <QRCode value={link} size={200} />
      </View>
      <Text style={styles.muted}>No account needed.</Text>
      <View style={styles.links}>
        <TextLink title="Share the link instead" onPress={() => void Share.share({ message: link }).catch(() => {})} />
        <CopyButton text={link} label="Copy the link" icon />
      </View>
      <View style={styles.people}>
        {names.length > 0 && (
          <View style={styles.faces}>
            {names.map((name, i) => (
              <Avatar key={i} name={name} size={32} />
            ))}
          </View>
        )}
        <Text style={styles.in} accessibilityLiveRegion="polite">
          {names.length === 0 ? "Waiting for your friends…" : `${listed(names)} ${names.length === 1 ? "is" : "are"} in`}
        </Text>
      </View>
    </Sheet>
  );
}

/** Everyone who joined without an account, then everyone else who has taken something. Not you. */
function whoIsIn(session: TableSession): string[] {
  const people = new Map(session.guests.filter((g) => !g.mappedMemberId).map((g) => [g.id, g.displayName]));
  for (const { id, displayName } of session.items.flatMap((i) => i.claimants)) if (id !== session.viewer.id && !people.has(id)) people.set(id, displayName);
  return [...people.values()];
}

const listed = (names: string[]) => (names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

const useStyles = makeStyles((c) => ({
  // Always white, in dark mode too: scanners need dark modules on a light background.
  qr: { alignSelf: "center", padding: space.lg, backgroundColor: "#ffffff", borderRadius: 18 },
  muted: { fontSize: font.sm, color: c.muted, textAlign: "center" },
  links: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space.xs },
  people: { alignItems: "center", gap: space.sm, minHeight: 40, justifyContent: "center" },
  faces: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: space.xs },
  in: { fontSize: font.base, fontWeight: "600", color: c.text, textAlign: "center" },
}));
