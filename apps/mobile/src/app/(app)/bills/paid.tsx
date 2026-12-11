import { exponent, parseMoney, toDecimalString } from "@kitty/money";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { Text } from "react-native";
import { Button } from "../../../components/Button";
import { ErrorBanner } from "../../../components/ErrorBanner";
import { Screen } from "../../../components/Screen";
import { TextField } from "../../../components/TextField";
import { useAction } from "../../../hooks/useAction";
import { useLedger } from "../../../ledger";
import { useOffline } from "../../../offline/OfflineProvider";
import { font, makeStyles } from "../../../theme";

/** Ticking a bill whose amount changes each month: what did it actually come to? Pre-filled with the estimate. */
export default function PaidBillScreen() {
  const styles = useStyles();
  const { id, dueOn, name, expected, currency } = useLocalSearchParams<{ id: string; dueOn: string; name: string; expected: string; currency: string }>();
  const router = useRouter();
  const ledger = useLedger();
  const { online } = useOffline();
  const [text, setText] = useState(toDecimalString(Number(expected), exponent(currency)));
  const [invalid, setInvalid] = useState<string | null>(null);
  const actualMinor = parseMoney(text, currency);
  const pay = useAction(
    useCallback(
      (key: string) =>
        ledger.PUT("/me/bills/{billId}/payments/{dueOn}", { params: { path: { billId: id, dueOn } }, body: { actualMinor: actualMinor ?? 0 }, headers: { "Idempotency-Key": key } }),
      [ledger, id, dueOn, actualMinor],
    ),
  );

  return (
    <Screen>
      <Stack.Screen options={{ title: name }} />
      <Text style={styles.body}>What did it come to this time?</Text>
      <TextField
        label="Amount paid"
        value={text}
        onChangeText={(t) => {
          setText(t);
          setInvalid(null);
        }}
        keyboardType="decimal-pad"
      />
      <ErrorBanner message={invalid ?? pay.error} />
      <Button
        title="Save"
        disabled={!online}
        busy={pay.busy}
        onPress={() => {
          if (!actualMinor) return setInvalid("Enter an amount above zero.");
          void pay.run().then((r) => r.ok && router.back());
        }}
      />
      {!online && <Text style={styles.body}>Needs a connection</Text>}
    </Screen>
  );
}

const useStyles = makeStyles((c) => ({
  body: { fontSize: font.base, color: c.muted },
}));
