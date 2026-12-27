import React, { useCallback, useMemo } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';

import { useReloadOnReturn } from '../hooks/useReloadOnReturn';
import { localDay, nextUpItems, planFeed } from '../plans/planFeed';
import { PlanMark } from '../plans/PlanMark';
import { feedMoney, usePlanFeed, type PlanFeed } from '../plans/PlansScreen';
import { font, makeStyles, space, useColors } from '../theme';

export type NextUpItem = {
  id: string;
  /** The plan's kind, for its mark (bowl, tin, bell or list), as on Plans; no mark without it. */
  kind?: string;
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
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  text: { flex: 1, gap: space.sm },
  mark: { width: 32, height: 32, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: c.brand50 },
  title: { fontSize: font.sm, fontWeight: '700', color: c.text },
}));

// Items arrive filtered and ordered (Needs you first); this only caps and renders them.
export function NextUp({ items, onOpen }: Props) {
  const styles = useStyles();
  const c = useColors();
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
            {item.kind ? (
              <View style={styles.mark} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                <PlanMark kind={item.kind} size={19} color={c.brand700} />
              </View>
            ) : null}
            <View style={styles.text}>
              <Text style={styles.body}>{item.groupName}</Text>
              <Text style={styles.title}>{item.title}</Text>
              {item.detail ? <Text style={styles.body}>{item.detail}</Text> : null}
              {amount ? <Text style={styles.title}>{amount}</Text> : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * Next up on Home: what needs me from the Plans tab's own feed (/me/plans, offline copy included), in the ledger's
 * order. Pressing one opens it on the Plans tab. Shows nothing until there's something to show, and no load errors:
 * the Plans tab has those. Home passes its own `feed`, so its pull and return read it again; without one, this reads
 * the feed itself and again on return.
 */
export function HomeNextUp({ feed }: { feed?: PlanFeed }) {
  return feed ? <FeedNextUp feed={feed} /> : <OwnNextUp />;
}

function OwnNextUp() {
  const feed = usePlanFeed();
  useReloadOnReturn(feed.reload);
  return <FeedNextUp feed={feed} />;
}

function FeedNextUp({ feed }: { feed: PlanFeed }) {
  const router = useRouter();
  const today = localDay(new Date());
  const model = useMemo(() => (feed.plans === null ? null : planFeed(feed.plans, { money: feedMoney, today })), [feed.plans, today]);
  const items = useMemo(() => (model === null ? [] : nextUpItems(model)), [model]);
  const open = useCallback(
    (id: string) => {
      const row = model?.needsYou.find((r) => r.key === id);
      if (row) router.navigate({ pathname: '/plans', params: { groupId: row.groupId, planId: row.planId } });
    },
    [model, router],
  );
  return <NextUp items={items} onOpen={open} />;
}
