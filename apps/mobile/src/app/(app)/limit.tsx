import { parseMoney, toDecimalString, exponent } from "@kitty/money";
import { Stack, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Switch, Text, View } from "react-native";
import { Button } from "../../components/Button";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Screen } from "../../components/Screen";
import { TextField } from "../../components/TextField";
import { useOwingLimit } from "../../home/limit";
import { coinTotals } from "../../home/totals";
import { useCachedLoad } from "../../hooks/useCachedLoad";
import { useLedger } from "../../ledger";
import { font, makeStyles } from "../../theme";

/** "I don't want to owe more than…": an amount in the main currency, kept on this phone. The home coin's ring fills toward it. */
export default function LimitScreen() {
  const styles = useStyles();
  const router = useRouter();
  const ledger = useLedger();
  const groups = useCachedLoad("groups", () => ledger.GET("/groups"), [ledger]);
  const ready = groups.data !== null; // until then the main currency isn't known: never guess it
  const main = coinTotals(groups.data ?? []).main;
  const { limit, loaded, save, clear, countBills, setCountBills } = useOwingLimit();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (ready && loaded && limit && limit.currency === main) setText(toDecimalString(limit.minor, exponent(main)));
  }, [ready, loaded, limit, main]);

  const done = () => (router.canGoBack() ? router.back() : router.replace("/account"));

  async function onSave() {
    if (!ready) return;
    const minor = parseMoney(text, main);
    if (!minor) return setError("Enter an amount above zero.");
    await save({ currency: main, minor });
    done();
  }

  return (
    <Screen>
      <Stack.Screen options={{ title: "Owing limit" }} />
      <Text style={styles.body}>The most you want to owe across your groups. The ring on the home coin fills toward it.</Text>
      <TextField
        label={ready ? `Most you want to owe (${main})` : "Most you want to owe"}
        value={text}
        onChangeText={(t) => {
          setText(t);
          setError(null);
        }}
        keyboardType="decimal-pad"
      />
      <View style={styles.row}>
        <Text style={styles.label}>Count bills toward my limit</Text>
        <Switch accessibilityLabel="Count bills toward my limit" value={countBills} onValueChange={(on) => void setCountBills(on)} />
      </View>
      <ErrorBanner message={error} />
      <Button title="Save" disabled={!ready} onPress={() => void onSave()} />
      <Button
        title="Turn off"
        variant="secondary"
        onPress={() => {
          void clear().then(done);
        }}
      />
    </Screen>
  );
}

const useStyles = makeStyles((c) => ({
  body: { fontSize: font.base, color: c.muted },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  label: { fontSize: font.base, color: c.text, flex: 1 },
}));
