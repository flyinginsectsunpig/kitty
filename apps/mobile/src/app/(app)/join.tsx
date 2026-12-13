import * as Clipboard from "expo-clipboard";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Text, View } from "react-native";
import { BandPage } from "../../components/BandPage";
import { Button } from "../../components/Button";
import { ErrorBanner } from "../../components/ErrorBanner";
import { TextField } from "../../components/TextField";
import { TextLink } from "../../components/TextLink";
import { useSky } from "../../groups/colour";
import { useGoBack } from "../../hooks/useGoBack";
import { Envelope } from "../../invites/Envelope";
import { inviteToken } from "../../lib/invite-link";
import { font, makeStyles, space } from "../../theme";

/**
 * For someone who was sent an invite link but opened Kitty on its own: one tap pastes it and opens the invite. What's
 * been copied is only read when they ask for it, and the box to type in opens when that isn't a Kitty link.
 */
export default function JoinScreen() {
  const styles = useStyles();
  const sky = useSky();
  const goBack = useGoBack("/groups");
  const router = useRouter();
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  function open(link: string) {
    const token = inviteToken(link);
    if (token) return router.replace({ pathname: "/invite/[token]", params: { token } });
    setTyping(true);
    setError("That doesn't look like a Kitty invite link.");
  }

  return (
    <BandPage band={sky.band} title="Join a group" onBack={goBack} filled>
      <View style={styles.page}>
        <View style={styles.envelope}>
          <Envelope />
        </View>
        <Text style={styles.title}>Got an invite link?</Text>
        <Text style={styles.body}>Copy it, then come back here.</Text>
        <Button title="Paste the link" icon="paste" variant={typing ? "secondary" : "primary"} onPress={() => void Clipboard.getStringAsync().then(open, () => open(""))} />
        <ErrorBanner message={error} />
        {typing ? (
          <>
            <TextField
              label="Invite link"
              value={text}
              onChangeText={(t) => {
                setText(t);
                setError(null);
              }}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
            />
            <Button title="Join" onPress={() => open(text)} />
          </>
        ) : (
          <TextLink title="Type it in instead" onPress={() => setTyping(true)} />
        )}
      </View>
    </BandPage>
  );
}

const useStyles = makeStyles((c) => ({
  page: { gap: space.md, paddingHorizontal: space.sm },
  envelope: { alignItems: "center", paddingTop: space.xxl, paddingBottom: space.lg },
  title: { fontSize: 24, fontWeight: "700", color: c.text, textAlign: "center" },
  body: { fontSize: font.base, color: c.muted, textAlign: "center", marginBottom: space.sm },
}));
