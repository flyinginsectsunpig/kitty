import type { NotificationSettingsDto, NotificationSettingsWriteDto } from "@kitty/api-client";
import { NOTIFICATION_ROWS, type NotificationField } from "@kitty/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { BandPage } from "../../components/BandPage";
import { ErrorBanner } from "../../components/ErrorBanner";
import { LoadState } from "../../components/Screen";
import { Toggle } from "../../components/Toggle";
import { useSky } from "../../groups/colour";
import { useAction } from "../../hooks/useAction";
import { useGoBack } from "../../hooks/useGoBack";
import { useLoad } from "../../hooks/useLoad";
import { useLedger } from "../../ledger";
import { BellCat } from "../../mascot/BellCat";
import { font, makeStyles, SNUG, space } from "../../theme";

/** Which news reaches this person, on the phone and by email. Each switch saves as it's flipped; the others wait meanwhile. */
export default function NotificationsScreen() {
  const styles = useStyles();
  const sky = useSky();
  const goBack = useGoBack("/account");
  const ledger = useLedger();
  const loaded = useLoad(() => ledger.GET("/me/notifications"), [ledger]);
  const [settings, setSettings] = useState<NotificationSettingsDto | null>(null);
  useEffect(() => setSettings(loaded.data), [loaded.data]);

  const [rings, setRings] = useState(0); // the cat's bell, once for each thing switched on

  const next = useRef<NotificationSettingsWriteDto | null>(null);
  const save = useAction(
    useCallback((key: string) => ledger.PUT("/me/notifications", { body: next.current!, headers: { "Idempotency-Key": key } }), [ledger]),
  );

  const flip = async (field: NotificationField, on: boolean) => {
    if (!settings) return;
    const before = settings;
    const updated = { ...settings, [field]: on };
    setSettings(updated);
    const { emailAvailable: _, ...body } = updated;
    next.current = body;
    if (!(await save.run()).ok) return setSettings(before); // put the switch back: it didn't save
    if (on) setRings((n) => n + 1);
  };

  return (
    <BandPage band={sky.band} title="Notifications" onBack={goBack} big={<View style={styles.cat}><BellCat rings={rings} /></View>}>
      <ErrorBanner message={save.error} />
      <LoadState state={loaded}>
        {() =>
          settings && (
            <>
              <View style={styles.card}>
                <View style={styles.heads} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                  <Text style={styles.head} maxFontSizeMultiplier={SNUG}>Phone</Text>
                  <Text style={styles.head} maxFontSizeMultiplier={SNUG}>Email</Text>
                </View>
                {NOTIFICATION_ROWS.map((row, i) => (
                  <View key={row.kind} style={[styles.row, i === 0 && styles.first]}>
                    <Text style={styles.label}>{row.label}</Text>
                    <View style={styles.cell}>
                      <Toggle label={`${row.label}: phone`} on={settings[row.push]} disabled={save.busy} onChange={(on) => void flip(row.push, on)} />
                    </View>
                    <View style={styles.cell}>
                      <Toggle label={`${row.label}: email`} on={settings[row.email]} disabled={save.busy || !settings.emailAvailable} onChange={(on) => void flip(row.email, on)} />
                    </View>
                  </View>
                ))}
              </View>
              {!settings.emailAvailable && <Text style={styles.muted}>Verify your email address to get email.</Text>}
            </>
          )
        }
      </LoadState>
    </BandPage>
  );
}

const useStyles = makeStyles((c) => ({
  card: { backgroundColor: c.card, borderRadius: 22, borderWidth: 1, borderColor: c.border, paddingHorizontal: space.lg },
  cat: { alignItems: "center", marginBottom: -space.lg }, // down to the card, which overlaps the band
  heads: { flexDirection: "row", justifyContent: "flex-end", paddingTop: space.md },
  head: { width: 64, textAlign: "center", fontSize: font.sm, color: c.muted },
  row: { minHeight: 64, flexDirection: "row", alignItems: "center", paddingVertical: space.sm, borderTopWidth: 1, borderTopColor: c.border },
  first: { borderTopWidth: 0 },
  label: { flex: 1, paddingRight: space.sm, fontSize: font.base, fontWeight: "600", color: c.text },
  cell: { width: 64, alignItems: "center" },
  muted: { fontSize: font.sm, color: c.muted },
}));
