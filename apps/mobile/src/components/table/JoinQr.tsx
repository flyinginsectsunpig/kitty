import { Share, Text, View } from "react-native";
import QRCode from "react-native-qrcode-svg";
import { config } from "../../config";
import { font, makeStyles, radius, space } from "../../theme";
import { Button } from "../Button";
import { CopyButton } from "../CopyButton";
import { Card } from "../Screen";

/** The same link web's QR code holds: a browser opens the web page (guests welcome), the app opens the bill. */
export const tableLink = (sessionId: string, groupId: string) => `${config.webUrl}/t/${sessionId}?g=${groupId}`;

export function JoinQr({ sessionId, groupId }: { sessionId: string; groupId: string }) {
  const styles = useStyles();
  const link = tableLink(sessionId, groupId);
  return (
    <Card>
      <Text style={styles.h2}>2. Everyone scans and taps what they had</Text>
      <View style={styles.qr} accessible accessibilityLabel="QR code to join this table">
        <QRCode value={link} size={200} />
      </View>
      <Text style={styles.muted}>No account needed. Friends in the group are recognised when signed in.</Text>
      <View style={styles.row}>
        <View style={styles.code}>
          <Text style={styles.codeText} numberOfLines={1} ellipsizeMode="middle">
            {link}
          </Text>
        </View>
        <CopyButton text={link} />
      </View>
      <Button title="Share link" variant="secondary" onPress={() => void Share.share({ message: link }).catch(() => {})} />
    </Card>
  );
}

const useStyles = makeStyles((c) => ({
  h2: { fontSize: font.base, fontWeight: "600", color: c.text },
  // Always white, in dark mode too: scanners need dark modules on a light background.
  qr: { alignSelf: "center", padding: space.md, backgroundColor: "#ffffff", borderRadius: radius.field },
  muted: { fontSize: font.sm, color: c.muted },
  row: { flexDirection: "row", alignItems: "center", gap: space.sm },
  // One line, cut in the middle (Copy has the full link). Not `selectable`: on Android that ignores numberOfLines.
  code: { flex: 1, backgroundColor: c.subtle, borderRadius: radius.field, padding: space.sm },
  codeText: { fontSize: 12, color: c.text },
}));
