import { formatMoney } from "@kitty/money";
import { Link, type Href } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { BandPage } from "../../../components/BandPage";
import { Icon, type IconName } from "../../../components/Icon";
import { LoadState } from "../../../components/Screen";
import { useSky } from "../../../groups/colour";
import { useOwingLimit } from "../../../home/limit";
import { useLoad } from "../../../hooks/useLoad";
import { useReloadOnReturn } from "../../../hooks/useReloadOnReturn";
import { useLedger } from "../../../ledger";
import { newsSummary } from "../../../notifications/summary";
import { useOffline } from "../../../offline/OfflineProvider";
import { ordinal } from "../../../personal/payday";
import { usePersonal } from "../../../personal/usePersonal";
import { font, makeStyles, space, useColors } from "../../../theme";

const FACE = 92;

/**
 * The Me tab: who is signed in, how their settings stand, and signing out, which works even if nothing else loaded. A
 * setting that hasn't loaded is blank: it never says "Off" or "Not set" by guessing.
 */
export default function AccountScreen() {
  const styles = useStyles();
  const sky = useSky();
  const ledger = useLedger();
  const { signOutSafely } = useOffline();
  const me = useLoad(() => ledger.GET("/me"), [ledger]);
  const news = useLoad(() => ledger.GET("/me/notifications"), [ledger]);
  const { groups, personal, main } = usePersonal();
  const { limit, loaded } = useOwingLimit();
  useReloadOnReturn(news.reload); // back from changing one of them
  useReloadOnReturn(personal.reload);

  // Until groups load the main currency isn't known: show the saved limit as it is rather than "Off".
  const limitText = limit && (groups.data === null || limit.currency === main) ? formatMoney(limit.minor, limit.currency) : "Off";
  const pay = personal.data && (personal.data.pay ? `On the ${ordinal(personal.data.pay.payday)}` : "Not set");

  return (
    <BandPage
      band={sky.band}
      title="Me"
      big={
        <View style={styles.who}>
          <LoadState state={me}>
            {(m) => (
              <>
                <View style={styles.face} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                  <Text allowFontScaling={false} style={styles.letter}>
                    {Array.from(m.displayName.trim())[0]?.toUpperCase() ?? "?"}
                  </Text>
                </View>
                <Text style={styles.name}>{m.displayName}</Text>
                {m.email && <Text style={styles.email}>{m.email}</Text>}
              </>
            )}
          </LoadState>
        </View>
      }
    >
      <View style={styles.card}>
        <Setting href="/notifications" icon="bell" label="Notifications" value={news.data && newsSummary(news.data)} first />
        <Setting href="/limit" icon="limit" label="Owing limit" value={loaded ? limitText : null} />
        <Setting href="/pay" icon="pay" label="Your pay" value={pay} />
      </View>
      <View style={styles.card}>
        <Pressable accessibilityRole="button" onPress={() => void signOutSafely()} style={({ pressed }) => [styles.row, styles.first, pressed && styles.pressed]}>
          <RowIcon name="signOut" />
          <Text style={styles.label}>Sign out</Text>
        </Pressable>
      </View>
    </BandPage>
  );
}

/** One setting, and how it stands now: `value` is null until that's known. */
function Setting({ href, icon, label, value, first = false }: { href: Href; icon: IconName; label: string; value: string | null; first?: boolean }) {
  const styles = useStyles();
  const c = useColors();
  return (
    <Link href={href} asChild>
      <Pressable accessibilityRole="link" accessibilityLabel={value ? `${label}, ${value}` : label}>
        {({ pressed }) => (
          <View style={[styles.row, first && styles.first, pressed && styles.pressed]}>
            <RowIcon name={icon} />
            <View style={styles.words}>
              <Text style={styles.label}>{label}</Text>
              <Text style={styles.value}>{value}</Text>
            </View>
            <Icon name="chevron" color={c.muted} size={18} />
          </View>
        )}
      </Pressable>
    </Link>
  );
}

function RowIcon({ name }: { name: IconName }) {
  return <Icon name={name} color={useColors().brand700} />;
}

const useStyles = makeStyles((c) => ({
  who: { minHeight: 170, alignItems: "center", gap: space.xs },
  face: { width: FACE, height: FACE, borderRadius: FACE / 2, marginBottom: space.sm, alignItems: "center", justifyContent: "center", backgroundColor: c.card },
  letter: { fontSize: 40, fontWeight: "700", color: c.brand700 },
  name: { fontSize: 27, fontWeight: "700", color: c.text, textAlign: "center" },
  email: { fontSize: font.base, color: c.muted, textAlign: "center" },
  card: { backgroundColor: c.card, borderRadius: 22, borderWidth: 1, borderColor: c.border, paddingHorizontal: space.lg },
  row: { minHeight: 58, flexDirection: "row", alignItems: "center", gap: space.md, paddingVertical: space.sm, borderTopWidth: 1, borderTopColor: c.border },
  first: { borderTopWidth: 0 },
  pressed: { opacity: 0.6 },
  // Side by side, or with large text the value goes under its label, so an amount is never broken in two.
  words: { flex: 1, flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", columnGap: space.md },
  label: { flexShrink: 1, fontSize: font.base, fontWeight: "600", color: c.text },
  value: { flexShrink: 1, fontSize: font.base, color: c.muted },
}));
