import { parseMoney } from "@kitty/money";
import { useCallback, useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { AmountInput } from "../../components/AmountInput";
import { BandPage } from "../../components/BandPage";
import { Button } from "../../components/Button";
import { ErrorBanner } from "../../components/ErrorBanner";
import { LoadState } from "../../components/Screen";
import { TextLink } from "../../components/TextLink";
import { useSky } from "../../groups/colour";
import { useAction } from "../../hooks/useAction";
import { useGoBack } from "../../hooks/useGoBack";
import { useLedger } from "../../ledger";
import { inBox } from "../../lib/amount";
import { useOffline } from "../../offline/OfflineProvider";
import { paydayLine } from "../../personal/payday";
import { usePersonal } from "../../personal/usePersonal";
import { font, makeStyles, SNUG, space } from "../../theme";

const DAYS = Array.from({ length: 31 }, (_, i) => i + 1);

/** Your monthly pay and payday. Kitty uses them for "Left of your pay" on the coin; the period runs payday to payday. */
export default function PayScreen() {
  const styles = useStyles();
  const sky = useSky();
  const done = useGoBack("/personal");
  const ledger = useLedger();
  const { personal, groups, main, ready } = usePersonal();
  const { online } = useOffline();
  const current = personal.data?.pay ?? null;
  const [amount, setAmount] = useState("");
  const [payday, setPayday] = useState<number | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  useEffect(() => {
    if (current && current.currency === main) {
      setAmount(inBox(current.payMinor, main));
      setPayday(current.payday);
    }
  }, [current?.payMinor, current?.payday, current?.currency, main]);

  const payMinor = parseMoney(amount, main);
  const save = useAction(
    useCallback((key: string) => ledger.PUT("/me/pay", { body: { payMinor: payMinor ?? 0, currency: main, payday: payday ?? 0 }, headers: { "Idempotency-Key": key } }), [ledger, payMinor, main, payday]),
  );
  const clear = useAction(useCallback((key: string) => ledger.DELETE("/me/pay", { headers: { "Idempotency-Key": key } }), [ledger]));

  function onSave() {
    if (!payMinor) return setInvalid("Enter your pay, above zero.");
    if (payday === null) return setInvalid("Tap the day you're paid on.");
    void save.run().then((r) => r.ok && done());
  }

  return (
    <BandPage
      band={sky.band}
      title="Your pay"
      onBack={done}
      big={<Text style={styles.intro}>Kitty counts your bills from one payday to the next.</Text>}
      footer={
        <>
          <ErrorBanner message={invalid ?? save.error ?? clear.error} />
          <Button title="Save" disabled={!ready || !online} busy={save.busy} onPress={onSave} />
          {current && <TextLink title="Remove pay" disabled={!online || clear.busy} onPress={() => void clear.run().then((r) => r.ok && done())} />}
          {!online && <Text style={styles.note}>Needs a connection</Text>}
        </>
      }
    >
      <LoadState state={groups}>
        {() => (
          <View style={styles.card}>
            <Text style={styles.small}>Paid each month</Text>
            <AmountInput
              label={`Monthly pay (${main})`}
              currency={main}
              value={amount}
              onChange={(t) => {
                setAmount(t);
                setInvalid(null);
              }}
              style={styles.amount}
            />
          </View>
        )}
      </LoadState>
      <View style={styles.card}>
        <Text style={styles.small}>Payday</Text>
        <View style={styles.days} accessibilityRole="radiogroup" accessibilityLabel="Payday, the day of the month">
          {DAYS.map((day) => (
            <Pressable
              key={day}
              accessibilityRole="radio"
              accessibilityLabel={String(day)}
              accessibilityState={{ checked: day === payday }}
              onPress={() => {
                setPayday(day);
                setInvalid(null);
              }}
              style={styles.cell}
            >
              {/* Kept as a view of its own: Android drops an empty one, and draws it square when the colour comes later. */}
              <View collapsable={false} style={[styles.day, day === payday && styles.chosen]}>
                <Text style={[styles.number, day === payday && styles.chosenNumber]} maxFontSizeMultiplier={SNUG}>
                  {day}
                </Text>
              </View>
            </Pressable>
          ))}
        </View>
        {payday !== null && <Text style={styles.small}>{paydayLine(payday)}</Text>}
      </View>
    </BandPage>
  );
}

const useStyles = makeStyles((c) => ({
  intro: { fontSize: font.base, color: c.muted },
  note: { fontSize: font.sm, color: c.muted, textAlign: "center" },
  card: { gap: space.xs, backgroundColor: c.card, borderRadius: 22, borderWidth: 1, borderColor: c.border, padding: space.lg },
  small: { fontSize: font.sm, color: c.muted },
  amount: { minHeight: 48, padding: 0, fontSize: font.title, fontWeight: "700", color: c.text, includeFontPadding: false },
  days: { flexDirection: "row", flexWrap: "wrap" },
  // A hair under a seventh: once rounded to whole pixels, exact sevenths are too wide and leave six to a row.
  cell: { width: "14.28%", minHeight: 48, alignItems: "center", justifyContent: "center" },
  day: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  chosen: { backgroundColor: c.brand600 },
  number: { fontSize: font.base, fontWeight: "600", color: c.text },
  chosenNumber: { color: c.onBrand },
}));
