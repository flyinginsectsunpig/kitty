import React from 'react';
import { Pressable, Text, View } from 'react-native';

import { font, makeStyles, space } from '../theme';

export type NextUpItem = {
  id: string;
  groupName: string;
  title: string;
  detail: string;
  amountLabel?: string;
};

type Props = {
  items: readonly NextUpItem[];
  onOpen: (id: string) => void;
};

const MAX_ITEMS = 3;

const useStyles = makeStyles((c) => ({
  section: { gap: space.sm },
  heading: { fontSize: font.lg, fontWeight: '700', color: c.text },
  body: { fontSize: font.sm, color: c.muted },
  row: { gap: space.sm },
  title: { fontSize: font.sm, fontWeight: '700', color: c.text },
}));

// Items arrive filtered and ordered (Needs you first); this only caps and renders them.
export function NextUp({ items, onOpen }: Props) {
  const styles = useStyles();
  if (items.length === 0) return null;
  const shown = items.slice(0, MAX_ITEMS);

  return (
    <View style={styles.section}>
      <Text style={styles.heading} accessibilityRole="header">
        Next up
      </Text>
      {shown.map((item) => {
        // Amount label is shown exactly as supplied; empty strings count as absent.
        const amount = item.amountLabel ? item.amountLabel : undefined;
        const label = [item.title, item.groupName, item.detail, amount]
          .filter(Boolean)
          .join(', ');
        return (
          <Pressable
            key={item.id}
            style={styles.row}
            accessible
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityHint="Opens details"
            onPress={() => onOpen(item.id)}
          >
            <Text style={styles.body}>{item.groupName}</Text>
            <Text style={styles.title}>{item.title}</Text>
            <Text style={styles.body}>{item.detail}</Text>
            {amount ? <Text style={styles.title}>{amount}</Text> : null}
          </Pressable>
        );
      })}
    </View>
  );
}
