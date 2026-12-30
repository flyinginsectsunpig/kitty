import { useGroupBalances } from "../../../home/useGroupBalances";
import { formatMoney } from "@kitty/money";
import Constants from "expo-constants";
import { Link, type Href } from "expo-router";
import { useState } from "react";
import { Linking, Platform, Pressable, Text, View } from "react-native";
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
import { font, makeStyles, space, useColors } from "../../../theme";

const FACE = 92;

const RELEASES = "github.com/flyinginsectsunpig/kitty/releases";
const RELEASES_API = "https://api.github.com/repos/flyinginsectsunpig/kitty/releases?per_page=100";
const CHECK_TIMEOUT_MS = 10_000;

type Version = readonly [number, number, number];

/** A plain X.Y.Z as numbers; null for anything else, a pre-release included. */
function parseVersion(text: unknown): Version | null {
  const m = typeof text === "string" ? /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.exec(text) : null;
  return m && [Number(m[1]), Number(m[2]), Number(m[3])];
}

const compare = (a: Version, b: Version) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** The version a GitHub release offers, or null unless it's a stable mobile-vX.Y.Z with its own APK attached. */
function offered(release: any): Version | null {
  const tag: unknown = release?.tag_name;
  if (typeof tag !== "string" || !tag.startsWith("mobile-v") || release.draft !== false || release.prerelease !== false) return null;
  const hasApk = Array.isArray(release.assets) && release.assets.some((a: any) => a?.name === `kitty-${tag}.apk` && a.state === "uploaded");
  return hasApk ? parseVersion(tag.slice("mobile-v".length)) : null;
}

/** The newest release above `installed`, or null if there's none. Throws if GitHub can't be asked, or takes too long. */
async function findUpdate(installed: Version): Promise<string | null> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // React Native's fetch on Android never gives up on its own.
  const giveUp = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abort.abort();
      reject(new Error("timed out"));
    }, CHECK_TIMEOUT_MS);
  });
  const ask = async (): Promise<unknown> => {
    const response = await fetch(RELEASES_API, { credentials: "omit", headers: { Accept: "application/vnd.github+json" }, signal: abort.signal });
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    return response.json();
  };
  const releases = await Promise.race([ask(), giveUp]).finally(() => clearTimeout(timer));
  if (!Array.isArray(releases)) throw new Error("not a list of releases");
  const newer = releases.map(offered).filter((v): v is Version => v !== null && compare(v, installed) > 0);
  return newer.sort(compare).at(-1)?.join(".") ?? null;
}

/**
 * The Me tab: who is signed in, how their settings stand, which version this is, and signing out, which works even if
 * nothing else loaded. A setting that hasn't loaded is blank: it never says "Off" or "Not set" by guessing.
 */
export default function AccountScreen() {
  const styles = useStyles();
  const sky = useSky();
  const ledger = useLedger();
  const { signOutSafely } = useOffline();
  const me = useLoad(() => ledger.GET("/me"), [ledger]);
  const news = useLoad(() => ledger.GET("/me/notifications"), [ledger]);
  const { main, ready } = useGroupBalances();
  const { limit, loaded } = useOwingLimit();
  useReloadOnReturn(news.reload); // back from changing one of them

  // Until groups load the main currency isn't known: show the saved limit as it is rather than "Off".
  const limitText = limit && (!ready || limit.currency === main) ? formatMoney(limit.minor, limit.currency) : "Off";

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
      </View>
      {Platform.OS === "android" && <AppVersion />}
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

/**
 * The installed version, and a check for a newer one. The APK comes from GitHub, not a store, so nothing else would say.
 * It asks only when tapped, and never downloads or installs: a newer version's page opens in the browser.
 */
function AppVersion() {
  const styles = useStyles();
  const [checking, setChecking] = useState(false);
  const [newer, setNewer] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const installed = Constants.expoConfig?.version;

  const check = async () => {
    setChecking(true);
    setNewer(null);
    setSaid("Checking…");
    try {
      const current = parseVersion(installed);
      if (!current) throw new Error("no installed version to compare with");
      const found = await findUpdate(current);
      setNewer(found);
      setSaid(found ? `Kitty ${found} is available. Install it over this one, without uninstalling.` : "No newer version found.");
    } catch {
      setSaid("Couldn't check for updates. Try again later.");
    } finally {
      setChecking(false);
    }
  };

  // The address is built from the checked numbers, never taken from GitHub's answer.
  const open = () => Linking.openURL(`https://${RELEASES}/tag/mobile-v${newer}`).catch(() => setSaid(`Couldn't open the page. Go to ${RELEASES} in your browser.`));

  return (
    <View style={styles.card}>
      <View accessible style={[styles.row, styles.first]}>
        <RowIcon name="check" />
        <View style={styles.words}>
          <Text style={styles.label}>Version</Text>
          <Text style={styles.value}>{installed ?? "Unknown"}</Text>
        </View>
      </View>
      <Pressable accessibilityRole="button" accessibilityState={{ disabled: checking, busy: checking }} disabled={checking} onPress={() => void check()}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
        <RowIcon name="repeat" />
        <Text style={styles.label}>Check for updates</Text>
      </Pressable>
      {!!said && <Text accessibilityLiveRegion="polite" style={styles.said}>{said}</Text>}
      {newer && (
        <Pressable accessibilityRole="link" onPress={() => void open()} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
          <RowIcon name="link" />
          <Text style={styles.label}>{`Get Kitty ${newer} on GitHub`}</Text>
        </Pressable>
      )}
    </View>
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
  said: { paddingBottom: space.md, fontSize: font.base, color: c.muted },
}));
