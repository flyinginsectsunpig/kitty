import { useLocalSearchParams, useRouter } from "expo-router";
import { ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "../auth/AuthProvider";
import { Button } from "../components/Button";
import { useSky } from "../groups/colour";
import { IconCat } from "../mascot/IconCat";
import { font, makeStyles, space } from "../theme";

/** Signed out: what Kitty is, and the way in. Sign in and sign up are each their own native screen. */
export default function SignIn() {
  const styles = useStyles();
  const sky = useSky();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { notice } = useAuth();
  const router = useRouter();
  const { next } = useLocalSearchParams<{ next?: string }>();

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
        <Button title="Sign in" onPress={() => router.push({ pathname: "/sign-in-email", params: next ? { next } : {} })} />
        <Button title="Sign up" variant="secondary" onPress={() => router.push({ pathname: "/sign-up", params: next ? { next } : {} })} />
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
}));
