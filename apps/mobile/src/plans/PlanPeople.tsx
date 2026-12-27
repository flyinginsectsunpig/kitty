import { Text } from "react-native";
import { Button } from "../components/Button";
import { Card } from "../components/Screen";
import { font, makeStyles } from "../theme";

/** Most names said on the card; the rest are counted. */
const SHOWN = 4;

export const PEOPLE_MESSAGES = {
  alone: (group: string) => `Just you in ${group} so far. Add names, or invite friends to join.`,
  invite: (group: string) => `Add names or invite friends to ${group}.`,
  offline: "Adding people and inviting need a connection.",
} as const;

export const peopleLabel = (group: string) => `Add people or invite friends to ${group}`;

/** "You, Bob, Cat and 2 more" for the people on the card. */
function said(names: readonly string[]): string {
  const shown = names.slice(0, SHOWN).map((n) => (n === "you" ? "You" : n));
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and ${more} more`;
  return shown.length < 2 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}

export type PlanPeopleProps = {
  groupName: string;
  /** Who's in the group, as the plan's own read last listed them ("you" for me). Unknown, a list's: nobody is named. */
  names?: readonly string[];
  /** The group was made with this plan just now, so it's only me. */
  fresh?: boolean;
  online: boolean;
  /** Opens the group's own People page (its Members route), where names are added and invites made. */
  onOpen: () => void;
};

/**
 * Who a plan is shared with, on its details (phase 5): the group's people as already read, never read again for this, and
 * the way to the group's People page to add names or invite friends. Nothing is sent from here: adding and inviting are the
 * People page's own, as it allows them.
 */
export function PlanPeople({ groupName, names, fresh = false, online, onOpen }: PlanPeopleProps) {
  const styles = useStyles();
  const alone = names ? names.length <= 1 : fresh;
  return (
    <Card>
      <Text accessibilityRole="header" style={styles.heading}>People</Text>
      {names && !alone && (
        <Text style={styles.body} accessibilityLabel={`${names.length} people in ${groupName}: ${said(names)}`}>
          {`${names.length} people: ${said(names)}`}
        </Text>
      )}
      <Text style={styles.small}>{alone ? PEOPLE_MESSAGES.alone(groupName) : PEOPLE_MESSAGES.invite(groupName)}</Text>
      <Button title="Add people or invite" accessibilityLabel={peopleLabel(groupName)} variant={alone ? "primary" : "secondary"} onPress={onOpen} />
      {!online && <Text style={styles.small}>{PEOPLE_MESSAGES.offline}</Text>}
    </Card>
  );
}

const useStyles = makeStyles((c) => ({
  heading: { fontSize: font.lg, fontWeight: "700", color: c.text },
  body: { fontSize: font.base, color: c.text },
  small: { fontSize: font.sm, color: c.muted },
}));
