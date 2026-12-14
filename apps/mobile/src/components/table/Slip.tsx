import type { TableSession } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import { useEffect, useRef, type ReactNode } from "react";
import { Animated, Easing, Pressable, Text, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { useReduceMotion } from "../../hooks/useReduceMotion";
import { billTotal } from "../../table/tip";
import { font, makeStyles, space, useColors } from "../../theme";
import { Avatar } from "../Avatar";
import { Icon } from "../Icon";

type Item = TableSession["items"][number];

const TOOTH = 14;
const EDGE = 9;
const TEETH = 120; // enough for any screen; what doesn't fit is cut off
const ZIGZAG = `M0 0${Array.from({ length: TEETH }, (_, i) => `L${(i + 0.5) * TOOTH} ${EDGE - 1}L${(i + 1) * TOOTH} 0`).join("")}`;
const DROP_MS = 250;
const ALL_WITHIN_MS = 700; // the last line starts falling no later than this
const CHARGES: Record<string, string> = { service: "Service", delivery: "Delivery" };

/**
 * A bill as a paper slip: its lines, its charges and the total, with a torn edge. Each line is taken by tapping it, and
 * your paw print lands on it; with `edits` a tap fixes the line instead. Without `onLine` nothing can be tapped.
 */
export function Slip({ session, meId, onLine, edits = false, appear = false, head, tipRow, tipName = "Tip", children }: {
  session: TableSession;
  meId: string | null;
  onLine?: (item: Item) => void;
  edits?: boolean;
  /** Lines that arrive while the slip is on screen drop in, one after another. */
  appear?: boolean;
  /** Above the lines. */
  head?: ReactNode;
  /** Just above the tip and the total. */
  tipRow?: ReactNode;
  /** "Tip 10%" when the percentage is known. */
  tipName?: string;
  /** Under the total. */
  children?: ReactNode;
}) {
  const styles = useStyles();
  const c = useColors();
  const money = (minor: number) => formatMoney(minor, session.currency);
  const known = useRef<ReadonlySet<string>>(new Set(session.items.map((i) => i.id)));
  const fresh = session.items.filter((i) => !known.current.has(i.id)).map((i) => i.id);
  useEffect(() => {
    known.current = new Set(session.items.map((i) => i.id));
  }, [session.items]);
  const gap = Math.min(150, ALL_WITHIN_MS / Math.max(1, fresh.length - 1));
  const tips = session.charges.filter((x) => x.kind === "tip");
  const others = session.charges.filter((x) => x.kind !== "tip");

  return (
    <View testID="slip">
      <View style={styles.paper}>
        {head}
        {session.items.map((item) => (
          <Line key={item.id} item={item} price={money(item.lineTotalMinor)} meId={meId} edits={edits} onPress={onLine && (() => onLine(item))}
            dropAfter={appear && fresh.includes(item.id) ? fresh.indexOf(item.id) * gap : null} />
        ))}
        {session.items.length > 0 && (
          <View style={styles.sums}>
            {others.map((x) => (
              <Sum key={x.id} name={CHARGES[x.kind] ?? "Other"} amount={money(x.amountMinor)} />
            ))}
            {tipRow}
            {tips.map((x) => (
              <Sum key={x.id} name={tipName} amount={money(x.amountMinor)} />
            ))}
            <View style={styles.sum}>
              <Text style={styles.sumName}>Total</Text>
              <Text style={styles.total}>{money(billTotal(session))}</Text>
            </View>
          </View>
        )}
        {children}
      </View>
      <View style={styles.edge} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <Svg width={TEETH * TOOTH} height={EDGE}>
          <Path d={`${ZIGZAG}Z`} fill={c.card} />
          <Path d={ZIGZAG} fill="none" stroke={c.border} strokeWidth={1} />
        </Svg>
      </View>
    </View>
  );
}

function Sum({ name, amount }: { name: string; amount: string }) {
  const styles = useStyles();
  return (
    <View style={styles.sum}>
      <Text style={styles.sumName}>{name}</Text>
      <Text style={styles.sumAmount}>{amount}</Text>
    </View>
  );
}

function Line({ item, price, meId, edits, onPress, dropAfter }: { item: Item; price: string; meId: string | null; edits: boolean; onPress?: () => void; dropAfter: number | null }) {
  const styles = useStyles();
  const reduce = useReduceMotion();
  const delay = useRef(dropAfter).current; // only as it was when the line arrived
  const drop = useRef(new Animated.Value(delay === null ? 1 : 0)).current;
  useEffect(() => {
    if (delay === null) return;
    if (reduce) return drop.setValue(1);
    const falling = Animated.timing(drop, { toValue: 1, delay, duration: DROP_MS, easing: Easing.out(Easing.quad), useNativeDriver: true });
    falling.start();
    return () => falling.stop();
  }, [delay, drop, reduce]);

  const mine = item.claimants.some((c) => c.id === meId);
  const others = item.claimants.filter((c) => c.id !== meId);
  const count = item.quantity > 1 ? `${item.quantity} × ` : "";
  const who = item.claimants.length === 0 ? "nobody yet" : item.claimants.map((c) => (c.id === meId ? "you" : c.displayName)).join(", ");
  const inside = (
    <>
      {!edits && <PawSpot on={mine} />}
      <View style={styles.grow}>
        <View style={styles.names}>
          {count !== "" && <Text style={styles.count}>{count}</Text>}
          <Text style={styles.name}>{item.description}</Text>
        </View>
        {item.claimants.length > 0 && (
          <View style={styles.takers}>
            {others.map((c) => (
              <Avatar key={c.id} name={c.displayName} size={22} />
            ))}
            <Text style={styles.small}>{item.claimants.length > 1 ? `shared by ${item.claimants.length}` : mine ? "just you" : `just ${others[0]!.displayName}`}</Text>
          </View>
        )}
      </View>
      <Text style={styles.price}>{price}</Text>
    </>
  );
  const look = [styles.line, mine && !edits && styles.mine];
  return (
    <Animated.View style={{ opacity: drop, transform: [{ translateY: drop.interpolate({ inputRange: [0, 1], outputRange: [-16, 0] }) }] }}>
      {onPress ? (
        <Pressable
          accessibilityRole={edits ? "button" : "checkbox"}
          accessibilityLabel={edits ? `Fix ${count}${item.description}, ${price}` : `${count}${item.description}, ${price}, ${who}`}
          accessibilityState={edits ? undefined : { checked: mine }}
          onPress={onPress}
          style={({ pressed }) => [look, pressed && styles.pressed]}
        >
          {inside}
        </Pressable>
      ) : (
        <View accessible accessibilityLabel={`${count}${item.description}, ${price}, ${who}`} style={look}>
          {inside}
        </View>
      )}
    </Animated.View>
  );
}

/** The round space at the start of a line. Your paw print stamps down in it when you take the line. */
function PawSpot({ on }: { on: boolean }) {
  const styles = useStyles();
  const c = useColors();
  const reduce = useReduceMotion();
  const stamp = useRef(new Animated.Value(1)).current;
  const was = useRef(on);
  useEffect(() => {
    const lands = on && !was.current;
    was.current = on;
    if (!lands || reduce) return stamp.setValue(1);
    stamp.setValue(0);
    Animated.timing(stamp, { toValue: 1, duration: 300, easing: Easing.bezier(0.2, 1.6, 0.4, 1), useNativeDriver: true }).start();
  }, [on, reduce, stamp]);
  if (!on) return <View style={[styles.spot, styles.empty]} />;
  return (
    <Animated.View
      testID="paw"
      style={[
        styles.spot,
        { transform: [{ scale: stamp.interpolate({ inputRange: [0, 1], outputRange: [1.9, 1] }) }, { rotate: stamp.interpolate({ inputRange: [0, 1], outputRange: ["-14deg", "0deg"] }) }] },
      ]}
    >
      <Icon name="paw" color={c.brand600} size={26} />
    </Animated.View>
  );
}

const useStyles = makeStyles((c) => ({
  paper: {
    backgroundColor: c.card, borderTopLeftRadius: 14, borderTopRightRadius: 14, borderWidth: 1, borderBottomWidth: 0, borderColor: c.border, paddingTop: space.xs, paddingBottom: space.sm, overflow: "hidden",
  },
  edge: { height: EDGE, overflow: "hidden" },
  line: {
    flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 56, paddingVertical: space.sm, paddingHorizontal: space.lg, borderBottomWidth: 1, borderStyle: "dashed", borderColor: c.border,
  },
  mine: { backgroundColor: c.brand50 },
  pressed: { opacity: 0.6 },
  grow: { flex: 1, gap: 2 },
  names: { flexDirection: "row", alignItems: "baseline" },
  name: { flexShrink: 1, fontSize: font.base, fontWeight: "600", color: c.text },
  count: { fontSize: font.base, color: c.muted },
  takers: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.xs },
  small: { fontSize: 13, color: c.muted },
  price: { fontSize: font.base, fontWeight: "600", color: c.text, fontVariant: ["tabular-nums"] },
  spot: { width: 30, height: 30, alignItems: "center", justifyContent: "center" },
  empty: { borderRadius: 15, borderWidth: 2, borderStyle: "dashed", borderColor: c.faint },
  sums: { gap: space.sm, paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.xs },
  sum: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: space.md },
  sumName: { flexShrink: 1, fontSize: 15, color: c.muted },
  sumAmount: { fontSize: 15, color: c.muted, fontVariant: ["tabular-nums"] },
  total: { fontSize: font.lg, fontWeight: "700", color: c.text, fontVariant: ["tabular-nums"] },
}));
