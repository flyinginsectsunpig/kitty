import { useState } from "react";
import { Text } from "react-native";
import { BandPage } from "../components/BandPage";
import { Button } from "../components/Button";
import { ErrorBanner } from "../components/ErrorBanner";
import { TextField } from "../components/TextField";
import { TextLink } from "../components/TextLink";
import { config } from "../config";
import { useSky } from "../groups/colour";
import { font, makeStyles } from "../theme";
import { normalizeCode, verifyEmailWithCode } from "./mail-code";

/**
 * Verifies an account's email with the one-time code Keycloak emailed it, natively: there's no link to open. It never
 * signs in by itself: `onSignIn` takes the user back to sign in as usual (which also emails a new code while unverified).
 */
export function VerifyEmailCode({ email, onBack, onSignIn }: { email: string; onBack: () => void; onSignIn: () => void }) {
  const styles = useStyles();
  const sky = useSky();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verified, setVerified] = useState(false);

  async function submit() {
    if (busy) return;
    const valid = normalizeCode(code);
    if (!valid) return setError("Enter the 16-character code from the email.");
    setBusy(true);
    setError(null);
    try {
      const result = await verifyEmailWithCode({ issuer: config.authIssuer, email, code: valid });
      if (result === "badCode") return setError("That code didn't work. Check it and try again, or sign in again for a new one.");
      setCode("");
      if (result === "verified") return setVerified(true);
      setError("That code couldn't verify your email. Sign in again to get a new one.");
    } catch {
      setError("Couldn't reach Kitty to check your code. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (verified) {
    return (
      <BandPage band={sky.band} title="Email verified" onBack={onBack} footer={<Button title="Go to sign in" onPress={onSignIn} />}>
        <Text style={styles.body}>Your email is verified. Sign in to start using Kitty.</Text>
      </BandPage>
    );
  }

  return (
    <BandPage band={sky.band} title="Check your email" onBack={onBack} footer={<Button title="Verify email" onPress={() => void submit()} busy={busy} disabled={!code.trim()} />}>
      <Text style={styles.body}>We've emailed a code to {email}. Enter it here to verify your account: it works once, and expires in a few minutes.</Text>
      <TextField
        label="Code"
        value={code}
        onChangeText={(t) => {
          setCode(t);
          setError(null);
        }}
        autoCapitalize="characters"
        autoCorrect={false}
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
        maxLength={24}
        returnKeyType="done"
        onSubmitEditing={() => void submit()}
      />
      <ErrorBanner message={error} />
      <TextLink title="No code? Sign in again to get a new one" grey onPress={onSignIn} />
    </BandPage>
  );
}

const useStyles = makeStyles((c) => ({
  body: { fontSize: font.base, color: c.text, lineHeight: 22 },
}));
