import { Text, View } from "react-native";
import { Button } from "../components/Button";
import { Chips } from "../components/Chips";
import { ErrorBanner } from "../components/ErrorBanner";
import { font, makeStyles, space } from "../theme";
import { CORRECTION_MESSAGES, CORRECTION_NAME, type Correction } from "./potCorrectionModel";
import { fit, type Room } from "./PotPeople";

/**
 * Picking one of the caller's own pot entries to reverse, on its details (phase 5): each one that can be reversed now,
 * picked by the person and never for them, and each one that can't yet, with what has to be reversed first, its figures
 * whole in `room` (fit). Nothing is sent from here: Review hands it to the details screen, which checks it
 * (potCorrectionModel) and confirms it like every other money action.
 */
export function PotCorrections({ corrections, entryId, error, room, onPick, onReview, onCancel }: {
  corrections: Correction[];
  entryId: string | null;
  error: string | null;
  room: Room;
  onPick: (entryId: string) => void;
  onReview: () => void;
  onCancel: () => void;
}) {
  const styles = useStyles();
  const open = corrections.filter((c) => c.blocked === null);
  const blocked = corrections.filter((c) => c.blocked !== null);
  return (
    <>
      <Text accessibilityRole="header" style={styles.heading}>{CORRECTION_NAME}</Text>
      <Text style={styles.small}>{CORRECTION_MESSAGES.intro}</Text>
      {open.length > 0 && (
        <Chips
          label={CORRECTION_MESSAGES.entries}
          options={open.map((c) => c.id)}
          value={entryId ?? ""}
          onChange={onPick}
          render={(id) => open.find((c) => c.id === id)?.label ?? ""}
        />
      )}
      {blocked.length > 0 && (
        <View style={styles.field}>
          <Text style={styles.label}>{CORRECTION_MESSAGES.blockedHeading}</Text>
          {blocked.map((c) => (
            <View key={c.id} style={styles.entry} accessible accessibilityLabel={`${c.label}. ${c.blocked}`}>
              <Text style={styles.body} {...fit(c.label, font.base, room)}>{c.label}</Text>
              <Text style={styles.small} {...fit(c.blocked!, font.sm, room)}>{c.blocked}</Text>
            </View>
          ))}
        </View>
      )}
      <ErrorBanner message={error} />
      {open.length > 0 && <Button title="Review" accessibilityLabel="Review the reversal" onPress={onReview} />}
      <Button title="Cancel" variant="secondary" onPress={onCancel} />
    </>
  );
}

const useStyles = makeStyles((c) => ({
  heading: { fontSize: font.lg, fontWeight: "700", color: c.text },
  label: { fontSize: font.sm, fontWeight: "500", color: c.muted },
  body: { fontSize: font.base, color: c.text },
  small: { fontSize: font.sm, color: c.muted },
  field: { gap: space.xs },
  entry: { gap: 2, paddingVertical: space.xs },
}));
