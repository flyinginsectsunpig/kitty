import { formatMoney, parseMoney } from "@kitty/money";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, Text, TextInput, View } from "react-native";
import { BandPage } from "../../components/BandPage";
import { Button } from "../../components/Button";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Icon } from "../../components/Icon";
import { LoadState } from "../../components/Screen";
import { TextLink } from "../../components/TextLink";
import { Toggle } from "../../components/Toggle";
import { useSky } from "../../groups/colour";
import { CoinDisc } from "../../home/CoinDisc";
import { owingFace } from "../../home/faces";
import { useOwingLimit } from "../../home/limit";
import { stepped } from "../../home/limitSteps";
import { coinTotals } from "../../home/totals";
import { useGoBack } from "../../hooks/useGoBack";
import { inBox } from "../../lib/amount";
import { personalTotals } from "../../personal/totals";
import { usePersonal } from "../../personal/usePersonal";
import { font, makeStyles, space, useColors } from "../../theme";

const COIN = 222;

/**
 * "I don't want to owe more than…": an amount in the main currency, kept on this phone. The coin is Home's, its ring
 * filling toward the limit as it changes; nothing is saved until Save, except whether bills count.
 */
export default function LimitScreen() {
  const styles = useStyles();
  const c = useColors();
  const sky = useSky();
  const done = useGoBack("/account");
  const { groups, personal, main, ready } = usePersonal(); // until groups load the main currency isn't known: never guess it
  const { limit, loaded, save, clear, countBills, setCountBills } = useOwingLimit();
  const [text, setText] = useState("");
  const [typing, setTyping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = limit && limit.currency === main ? limit.minor : null;
  useEffect(() => {
    if (ready && loaded && saved !== null) setText(inBox(saved, main));
  }, [ready, loaded, saved, main]);

  const minor = parseMoney(text, main) || null; // what's in the box, when it's an amount above zero
  const change = (t: string) => {
    setText(t);
    setError(null);
  };
  const step = (by: 1 | -1) => minor && change(inBox(stepped(minor, by, main), main));

  async function onSave() {
    if (!minor) return setError("Enter an amount above zero.");
    await save({ currency: main, minor });
    done();
  }

  return (
    <BandPage
      band={sky.band}
      title="Owing limit"
      onBack={done}
      big={<Text style={styles.intro}>The most you want to owe, across all your groups.</Text>}
      footer={
        <>
          <ErrorBanner message={error} />
          <Button title="Save" disabled={!ready} onPress={() => void onSave()} />
          {limit && <TextLink title="Turn off" onPress={() => void clear().then(done)} />}
        </>
      }
    >
      <LoadState state={groups}>
        {(list) => {
          const face = owingFace(coinTotals(list), minor ? { currency: main, minor } : null, personal.data && personalTotals(personal.data, main), countBills);
          return (
            <>
              <View style={styles.coin}>
                <CoinDisc size={COIN} rim={10} fraction={face.fraction} ring={face.over ? c.owes : c.brand700}>
                  {personal.data === null && personal.loading ? (
                    <ActivityIndicator accessibilityLabel="Loading" /> // bills are part of it: no figure without them
                  ) : (
                    <View style={styles.words}>
                      <Text style={styles.small}>You owe</Text>
                      <Text style={styles.amount} adjustsFontSizeToFit numberOfLines={1}>
                        {face.amount}
                      </Text>
                      {face.line && <Text style={[styles.small, face.over && styles.over]}>{face.line}</Text>}
                    </View>
                  )}
                </CoinDisc>
              </View>
              {loaded && (
                <View style={styles.limit}>
                  {minor !== null && <Step icon="minus" label="Lower" onPress={() => step(-1)} />}
                  <View style={styles.middle}>
                    <Text style={styles.small}>Limit</Text>
                    <TextInput
                      accessibilityLabel={`Most you want to owe (${main})`}
                      autoFocus={saved === null}
                      value={typing || !minor ? text : formatMoney(minor, main)}
                      onChangeText={change}
                      onFocus={() => setTyping(true)}
                      onBlur={() => setTyping(false)}
                      keyboardType="decimal-pad"
                      placeholder={inBox(0, main)}
                      placeholderTextColor={c.faint}
                      maxFontSizeMultiplier={1.3}
                      style={styles.box}
                    />
                  </View>
                  {minor !== null && <Step icon="plus" label="Higher" onPress={() => step(1)} />}
                </View>
              )}
              <Text style={styles.hint}>Tap the amount to type your own.</Text>
              <View style={styles.card}>
                <Text style={styles.label}>Count bills too</Text>
                <Toggle label="Count bills too" on={countBills} onChange={(on) => void setCountBills(on)} />
              </View>
            </>
          );
        }}
      </LoadState>
    </BandPage>
  );
}

function Step({ icon, label, onPress }: { icon: "plus" | "minus"; label: string; onPress: () => void }) {
  const styles = useStyles();
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [styles.step, pressed && styles.pressed]}>
      <Icon name={icon} color={c.brand700} size={24} />
    </Pressable>
  );
}

const useStyles = makeStyles((c) => ({
  intro: { fontSize: font.base, color: c.muted },
  coin: { alignItems: "center" },
  words: { alignItems: "center", gap: space.xs, paddingHorizontal: space.xl },
  small: { fontSize: font.sm, color: c.muted, textAlign: "center" },
  over: { color: c.owes, fontWeight: "600" },
  amount: { fontSize: font.title, fontWeight: "700", color: c.text },
  limit: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space.sm },
  middle: { flex: 1, alignItems: "center" },
  box: { alignSelf: "stretch", minHeight: 48, padding: 0, textAlign: "center", fontSize: 28, fontWeight: "700", color: c.text, includeFontPadding: false },
  step: { width: 54, height: 54, borderRadius: 27, alignItems: "center", justifyContent: "center", backgroundColor: c.card, borderWidth: 1, borderColor: c.border },
  pressed: { opacity: 0.6 },
  hint: { fontSize: font.sm, color: c.muted, textAlign: "center", marginTop: -space.sm },
  card: { minHeight: 64, flexDirection: "row", alignItems: "center", gap: space.md, backgroundColor: c.card, borderRadius: 22, borderWidth: 1, borderColor: c.border, paddingHorizontal: space.lg, paddingVertical: space.sm },
  label: { flex: 1, fontSize: font.base, fontWeight: "600", color: c.text },
}));
