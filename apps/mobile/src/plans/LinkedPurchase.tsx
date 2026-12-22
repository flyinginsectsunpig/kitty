import type { LedgerClient } from "@kitty/api-client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { Button } from "../components/Button";
import { ErrorBanner } from "../components/ErrorBanner";
import { font, makeStyles, radius, space } from "../theme";
import { LINK_MESSAGES, LINK_NAMES, readPurchasePage, type LinkKind, type Purchase, type PurchaseList } from "./linkedPurchaseModel";

/** The group's purchases as read for linking on one screen: only ever this screen's group, and nothing until asked for. */
export type LinkState = {
  purchases: Purchase[];
  /** Where the next page starts, or null once the oldest was read. */
  cursor: string | null;
  loading: boolean;
  /** Why the last read failed, or null. */
  failed: string | null;
  picked: string | null;
  /** Purchases the ledger refused to link here: never offered again on this screen. */
  refused: ReadonlySet<string>;
};

/**
 * Reading the group's purchases for linking (phase 5), a page at a time, newest first, only once asked: each read answers
 * only the one that asked for it last, and none once it's closed or the screen is gone. `onGone` hears the group refusing
 * the read (the caller is no longer in it), for the screen to read the plan again.
 */
export function useLinkedPurchases({ ledger, groupId, onGone }: { ledger: LedgerClient; groupId: string; onGone(): void }) {
  const [state, setState] = useState<LinkState | null>(null);
  const latest = useRef(0);
  const alive = useRef(true);
  const now = useRef<LinkState | null>(null);
  const gone = useRef(onGone);
  gone.current = onGone;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const put = useCallback((next: LinkState | null) => {
    now.current = next;
    setState(next);
  }, []);

  /** Reads the page after `cursor` (the first with null), adding it to what's read, or starting again from the first. */
  const read = useCallback(async (cursor: string | null) => {
    const request = ++latest.current;
    const from = now.current;
    if (from === null) return;
    put({ ...from, loading: true, failed: null });
    const page = await readPurchasePage(ledger, groupId, cursor);
    const at = now.current;
    if (!alive.current || request !== latest.current || at === null) return;
    switch (page.kind) {
      case "ok": {
        const purchases = cursor === null ? page.value.items : [...at.purchases, ...page.value.items];
        // A pick stands only while its purchase is among those read.
        const picked = at.picked !== null && purchases.some((e) => e?.id === at.picked) ? at.picked : null;
        return put({ ...at, purchases, cursor: page.value.nextCursor, loading: false, failed: null, picked });
      }
      case "gone":
      case "missing":
        put(null);
        return gone.current();
      case "failed":
        return put({ ...at, loading: false, failed: page.message });
    }
  }, [ledger, groupId, put]);

  return {
    state,
    /** What's read and picked right now, past any render. */
    current: () => now.current,
    open() {
      put({ purchases: [], cursor: null, loading: true, failed: null, picked: null, refused: new Set() });
      void read(null);
    },
    more() {
      if (now.current?.cursor && !now.current.loading) void read(now.current.cursor);
    },
    /** Reads the newest page again, keeping what the ledger refused and the pick if it's still there. */
    refresh() {
      if (now.current) void read(null);
    },
    pick(expenseId: string) {
      if (now.current) put({ ...now.current, picked: expenseId });
    },
    /** The purchase as just read again, in place of the copy listed. */
    update(fresh: Purchase) {
      const at = now.current;
      if (at) put({ ...at, purchases: at.purchases.map((e) => (e?.id === fresh.id ? fresh : e)) });
    },
    /** The purchase is gone from the group's expenses. */
    drop(expenseId: string) {
      const at = now.current;
      if (at) put({ ...at, purchases: at.purchases.filter((e) => e?.id !== expenseId), picked: at.picked === expenseId ? null : at.picked });
    },
    /** The ledger refused to link it here: it isn't offered again. */
    refuse(expenseId: string) {
      const at = now.current;
      if (at) put({ ...at, refused: new Set([...at.refused, expenseId]), picked: at.picked === expenseId ? null : at.picked });
    },
    close() {
      latest.current += 1; // whatever is still out answers nobody
      put(null);
    },
  };
}

export type LinkedPurchases = ReturnType<typeof useLinkedPurchases>;

/**
 * Picking a purchase already in the group's expenses to link to a bill or spend from a pot, on its details (phase 5): what
 * linking does, what was read and why anything read isn't offered, each one offered with its amount, date and who paid it,
 * picked by the person and never for them. Nothing is sent from here: Review hands the pick to the details screen, which
 * reads it again, checks it (linkedPurchaseModel) and confirms it like every other money action.
 */
export function LinkedPurchase({ kind, state, list, error, checking, onPick, onMore, onRetry, onReview, onCancel }: {
  kind: LinkKind;
  state: LinkState;
  list: PurchaseList;
  error: string | null;
  /** The pick is being read again for its review. */
  checking: boolean;
  onPick: (expenseId: string) => void;
  onMore: () => void;
  onRetry: () => void;
  onReview: () => void;
  onCancel: () => void;
}) {
  const styles = useStyles();
  const first = state.loading && state.purchases.length === 0;
  return (
    <>
      <Text accessibilityRole="header" style={styles.heading}>{LINK_NAMES[kind]}</Text>
      <Text style={styles.body}>{LINK_MESSAGES.intro[kind]}</Text>
      <Text style={styles.small}>{LINK_MESSAGES.checked}</Text>
      {first ? (
        <ActivityIndicator accessibilityLabel={LINK_MESSAGES.loading} />
      ) : (
        <>
          {state.purchases.length > 0 && (
            <Text style={styles.small}>
              {`Checked the ${list.read} newest of the group's expenses${state.cursor === null ? ", which is all of them" : ""}.`}
            </Text>
          )}
          {list.notShown && <Text style={styles.small}>{list.notShown}</Text>}
          {list.options.length > 0 ? (
            <View style={styles.field} accessibilityRole="radiogroup" accessibilityLabel={LINK_MESSAGES.purchases}>
              <Text style={styles.label}>{LINK_MESSAGES.purchases}</Text>
              {list.options.map((o) => {
                const selected = o.id === state.picked;
                return (
                  <Pressable
                    key={o.id}
                    accessibilityRole="radio"
                    accessibilityLabel={o.label}
                    accessibilityState={{ selected, disabled: checking }}
                    disabled={checking}
                    onPress={() => onPick(o.id)}
                    style={[styles.option, selected && styles.selected]}
                  >
                    <Text style={styles.body}>{`${o.title} · ${o.amountText}`}</Text>
                    <Text style={styles.small}>{`${o.dateText} · ${o.paidBy}`}</Text>
                  </Pressable>
                );
              })}
            </View>
          ) : (
            !state.loading && state.failed === null && <Text style={styles.small}>{LINK_MESSAGES.none}</Text>
          )}
        </>
      )}
      <ErrorBanner message={state.failed ?? error} />
      {state.failed !== null && <Button title="Try again" variant="secondary" onPress={onRetry} />}
      {state.cursor !== null && !first && (
        <Button title={LINK_MESSAGES.more} variant="secondary" onPress={onMore} busy={state.loading} disabled={checking} />
      )}
      {list.options.length > 0 && (
        <Button title="Review" accessibilityLabel="Review the linked purchase" onPress={onReview} busy={checking} disabled={state.picked === null} />
      )}
      <Button title="Cancel" variant="secondary" onPress={onCancel} disabled={checking} />
    </>
  );
}

const useStyles = makeStyles((c) => ({
  heading: { fontSize: font.lg, fontWeight: "700", color: c.text },
  label: { fontSize: font.sm, fontWeight: "500", color: c.muted },
  body: { fontSize: font.base, color: c.text },
  small: { fontSize: font.sm, color: c.muted },
  field: { gap: space.xs },
  option: { minHeight: 48, gap: 2, padding: space.md, borderRadius: radius.field, borderWidth: 1, borderColor: c.fieldBorder, backgroundColor: c.card },
  selected: { borderColor: c.brand600, borderWidth: 2 },
}));
