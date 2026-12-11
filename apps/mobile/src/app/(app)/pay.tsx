import { exponent, parseMoney, toDecimalString } from "@kitty/money";
import { Stack, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Text } from "react-native";
import { Button } from "../../components/Button";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Screen } from "../../components/Screen";
import { TextField } from "../../components/TextField";
import { useAction } from "../../hooks/useAction";
import { useLedger } from "../../ledger";
import { useOffline } from "../../offline/OfflineProvider";
import { usePersonal } from "../../personal/usePersonal";
import { font, makeStyles } from "../../theme";

/** Your monthly pay and payday. Kitty uses them for "Left of your pay" on the coin; the period runs payday to payday. */
export default function PayScreen() {
  const styles = useStyles();
  const router = useRouter();
  const ledger = useLedger();
  const { personal, main, ready } = usePersonal();
  const { online } = useOffline();
  const current = personal.data?.pay ?? null;
  const [amount, setAmount] = useState("");
  const [day, setDay] = useState("1");
  const [invalid, setInvalid] = useState<string | null>(null);
  useEffect(() => {
    if (current && current.currency === main) {
      setAmount(toDecimalString(current.payMinor, exponent(main)));
      setDay(String(current.payday));
    }
  }, [current?.payMinor, current?.payday, current?.currency, main]);

  const payMinor = parseMoney(amount, main);
  const payday = /^\d{1,2}$/.test(day.trim()) ? Number(day.trim()) : NaN;
  const save = useAction(
    useCallback((key: string) => ledger.PUT("/me/pay", { body: { payMinor: payMinor ?? 0, currency: main, payday }, headers: { "Idempotency-Key": key } }), [ledger, payMinor, main, payday]),
  );
  const clear = useAction(useCallback((key: string) => ledger.DELETE("/me/pay", { headers: { "Idempotency-Key": key } }), [ledger]));
  const done = () => (router.canGoBack() ? router.back() : router.replace("/personal"));

  return (
    <Screen>
      <Stack.Screen options={{ title: "Your pay" }} />
      <Text style={styles.body}>What you're paid each month, and on which day. Kitty counts your bills from one payday to the next.</Text>
      <TextField
        label={ready ? `Monthly pay (${main})` : "Monthly pay"}
        value={amount}
        onChangeText={(t) => {
          setAmount(t);
          setInvalid(null);
        }}
        keyboardType="decimal-pad"
      />
      <TextField label="Payday (day of the month)" value={day} onChangeText={setDay} keyboardType="number-pad" />
      <ErrorBanner message={invalid ?? save.error ?? clear.error} />
      <Button
        title="Save"
        disabled={!ready || !online}
        busy={save.busy}
        onPress={() => {
          if (!payMinor) return setInvalid("Enter your pay, above zero.");
          if (!(payday >= 1 && payday <= 31)) return setInvalid("Payday is a day of the month, 1 to 31.");
          void save.run().then((r) => r.ok && done());
        }}
      />
      {current && <Button title="Remove pay" variant="secondary" disabled={!online} busy={clear.busy} onPress={() => void clear.run().then((r) => r.ok && done())} />}
      {!online && <Text style={styles.body}>Needs a connection</Text>}
    </Screen>
  );
}

const useStyles = makeStyles((c) => ({
  body: { fontSize: font.base, color: c.muted },
}));
