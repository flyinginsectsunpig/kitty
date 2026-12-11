import { Stack, useRouter } from "expo-router";
import { useState } from "react";
import { Text } from "react-native";
import { Button } from "../../components/Button";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Screen } from "../../components/Screen";
import { TextField } from "../../components/TextField";
import { inviteToken } from "../../lib/invite-link";
import { font, makeStyles } from "../../theme";

/** For someone who was sent an invite link but opened Kitty on its own: paste the link, open the invite. */
export default function JoinScreen() {
  const styles = useStyles();
  const router = useRouter();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  function onJoin() {
    const token = inviteToken(text);
    if (!token) return setError("That doesn't look like a Kitty invite link.");
    router.replace({ pathname: "/invite/[token]", params: { token } });
  }

  return (
    <Screen>
      <Stack.Screen options={{ title: "Join a group" }} />
      <Text style={styles.body}>Paste the invite link someone sent you.</Text>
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
      <ErrorBanner message={error} />
      <Button title="Join" onPress={onJoin} />
    </Screen>
  );
}

const useStyles = makeStyles((c) => ({
  body: { fontSize: font.base, color: c.muted },
}));
