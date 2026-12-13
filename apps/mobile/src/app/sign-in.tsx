import { safeNext } from "@kitty/core";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "../auth/AuthProvider";
import { Button } from "../components/Button";
import { ErrorBanner } from "../components/ErrorBanner";
import { useSky } from "../groups/colour";
import { IconCat } from "../mascot/IconCat";
import { font, makeStyles, space } from "../theme";

/** Signed out: what Kitty is, and the way in. Signing in happens on the sign-in page, in the browser. */
export default function SignIn() {
  const styles = useStyles();
  const sky = useSky();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { signIn, notice } = useAuth();
  const router = useRouter();
  const { next } = useLocalSearchParams<{ next?: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSignIn() {
    setBusy(true);
    setError(null);
    try {
      if (await signIn()) router.replace(safeNext(next, "/home"));
    } catch {
      setError("Couldn't reach Kitty to sign in. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <View testID="signed-out" style={[styles.page, { backgroundColor: sky.band }]}>
      <ScrollView contentContainerStyle={[styles.content, { paddingTop: insets.top + space.xl, paddingBottom: insets.bottom + space.xl }]}>
        <View style={styles.cat}>
          <IconCat width={Math.min(240, width * 0.62)} />
        </View>
        <Text accessibilityRole="header" style={styles.title}>
          Split costs, not friendships.
        </Text>
        <Text style={styles.lead}>Unlimited expenses, no ads, free forever.</Text>
        {notice && <Text style={styles.notice}>{notice}</Text>}
        <ErrorBanner message={error} />
        <Button title="Sign in" onPress={() => void onSignIn()} busy={busy} />
        <Text style={styles.hint}>New here? You can create an account on the next screen.</Text>
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  page: { flex: 1 },
  content: { flexGrow: 1, justifyContent: "center", paddingHorizontal: space.xl, gap: space.lg },
  cat: { alignItems: "center" },
  title: { fontSize: font.title, lineHeight: 37, fontWeight: "700", color: c.text, textAlign: "center" },
  lead: { fontSize: font.base, color: c.muted, textAlign: "center" },
  notice: { fontSize: font.sm, color: c.text, textAlign: "center" },
  hint: { fontSize: font.sm, color: c.muted, textAlign: "center" },
}));
