import { ICONS } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import type { Moment, Step } from "@/lib/moments";
import type { TableHandle } from "./Table";

/** Whatever happens, a moment is over by now: a tab in the background never reports its animations finishing. */
const LONGEST_MS = 3000;
/** Between one slip and the next, at most, and the whole round of them is spread over at most this. */
const STAGGER_MS = 110;
const ROUND_MS = 700;

const SLIP = {
  position: "absolute", left: "0", top: "0", width: "84px", height: "36px", margin: "-18px 0 0 -42px", zIndex: "5", opacity: "0",
  display: "flex", alignItems: "center", justifyContent: "center", gap: "4px", borderRadius: "8px", background: "#fff", color: "#1c1917",
  fontWeight: "700", fontSize: "14px", fontVariantNumeric: "tabular-nums", boxShadow: "0 3px 6px rgba(0,0,0,.2)",
} as const;
const COIN = { ...SLIP, width: "auto", minWidth: "36px", padding: "0 10px", borderRadius: "18px", background: "#fbbf24" } as const;

/**
 * Acts a moment out on the table's layer, step after step, with slips and coins that are made here, moved with `animate`, and gone when it
 * ends. Ending is never waited for by anyone: `signal` ends it at once, as does a click or a key elsewhere that starts something new, and it
 * is over within three seconds whatever the animations say. With reduced motion nothing is made at all.
 * `look` is told whom the cat should look at, and null at the end.
 */
export async function play(table: TableHandle, steps: Step[], moment: Moment, signal: AbortSignal, look?: (memberId: string | null) => void): Promise<void> {
  if (signal.aborted || globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const doc = table.layer.ownerDocument;
  const made: HTMLElement[] = [];
  const running: Animation[] = [];
  const timers: ReturnType<typeof setTimeout>[] = [];
  let over = false;

  const sleep = (ms: number) => new Promise<void>((resolve) => void timers.push(setTimeout(resolve, ms)));
  const make = (text: string, css: Record<string, string>, into: HTMLElement = table.layer) => {
    const el = doc.createElement("div");
    Object.assign(el.style, css);
    el.textContent = text;
    if (!over) {
      into.append(el);
      made.push(el);
    }
    return el;
  };
  const move = (el: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions) => {
    if (over) return Promise.resolve();
    const animation = el.animate(frames, { fill: "both", easing: "cubic-bezier(.2,.75,.3,1)", ...options });
    running.push(animation);
    return Promise.resolve(animation.finished).then(
      () => undefined,
      () => undefined,
    );
  };
  const at = (id: string) => `translate(${table.at(id).x}px,${table.at(id).y}px)`;
  const glance = (id: string, after = 0) => void timers.push(setTimeout(() => look?.(id), after));
  const cat = at("cat");
  const money = (minor: number) => formatMoney(minor, "currency" in moment ? moment.currency : "ZAR");
  // One slip or coin: shows at `from`, travels to `to`, and fades there.
  const travel = (el: HTMLElement, from: string, to: string, duration: number, delay = 0) =>
    move(el, [{ transform: `${from} scale(.7)`, opacity: 0 }, { offset: 0.12, transform: from, opacity: 1 }, { offset: 0.8, transform: to, opacity: 1 }, { transform: `${to} scale(.7)`, opacity: 0 }], { duration, delay });

  let slip: HTMLElement | null = null;
  const run = async (step: Step) => {
    switch (step) {
      case "box":
        return sleep(260);
      case "coin-in": {
        if (moment.kind !== "expense") return;
        glance(moment.payerId);
        const coin = make(money(moment.shares.reduce((sum, s) => sum + s.minor, 0)), COIN);
        return travel(coin, at(moment.payerId), cat, 500);
      }
      case "deal": {
        if (moment.kind !== "expense") return;
        const n = moment.shares.length;
        const gap = n > 1 ? Math.min(STAGGER_MS, ROUND_MS / (n - 1)) : 0;
        await Promise.all(
          moment.shares.map((s, i) => {
            glance(s.memberId, i * gap);
            return travel(make(money(s.minor), SLIP), cat, at(s.memberId), 900, i * gap);
          }),
        );
        return look?.(null);
      }
      case "slip": {
        if (moment.kind !== "payment") return;
        glance(moment.fromId);
        slip = make(money(moment.minor), SLIP);
        return move(slip, [{ transform: `${at(moment.fromId)} scale(.7)`, opacity: 0 }, { offset: 0.3, opacity: 1 }, { transform: cat, opacity: 1 }], { duration: 400 });
      }
      case "stamp": {
        if (!slip) return;
        make("Paid", { color: "#c2410c", border: "2px solid #c2410c", borderRadius: "6px", padding: "0 5px", fontSize: "12px", transform: "rotate(-5deg)" }, slip);
        return move(slip, [{ transform: cat }, { offset: 0.4, transform: `${cat} scale(1.08)` }, { transform: cat }], { duration: 300 });
      }
      case "coin-across": {
        if (moment.kind !== "payment") return;
        glance(moment.toId, 250);
        const coin = make(money(moment.minor), COIN);
        const back = slip ? move(slip, [{ transform: cat, opacity: 1 }, { transform: at(moment.fromId), opacity: 0 }], { duration: 700 }) : undefined;
        return Promise.all([travel(coin, at(moment.fromId), at(moment.toId), 700), back]);
      }
      case "slips-back": {
        if (moment.kind !== "payment") return;
        return Promise.all([moment.fromId, moment.toId].map((id, i) => travel(make("", { ...SLIP, width: "32px", margin: "-18px 0 0 -16px" }), at(id), cat, 500, i * 80)));
      }
      case "sleep":
        return sleep(300);
      case "bell": {
        if (moment.kind !== "reminder") return;
        glance(moment.memberId);
        const note = make("", { ...SLIP, width: "36px", margin: "-18px 0 0 -18px", color: "#c2410c" });
        const bell = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
        bell.setAttribute("viewBox", "0 0 24 24");
        bell.setAttribute("width", "22");
        bell.setAttribute("height", "22");
        bell.setAttribute("fill", "none");
        bell.setAttribute("stroke", "currentColor");
        bell.setAttribute("stroke-width", "1.8");
        const path = doc.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", ICONS.bell);
        bell.append(path);
        note.append(bell);
        const seat = table.layer.parentElement?.querySelector(`[data-seat="${moment.memberId}"]`);
        await travel(note, cat, at(moment.memberId), 700);
        const wobble = seat?.animate([0, -7, 7, -4, 0].map((deg) => ({ rotate: `${deg}deg` })), { duration: 250 });
        return Promise.resolve(wobble?.finished).then(
          () => undefined,
          () => undefined,
        );
      }
    }
  };

  const cut = new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
  try {
    await Promise.race([
      (async () => {
        for (const step of steps) {
          if (signal.aborted) return;
          await run(step);
        }
      })(),
      cut,
      sleep(LONGEST_MS),
    ]);
  } finally {
    over = true;
    timers.forEach(clearTimeout);
    running.forEach((animation) => {
      try {
        animation.cancel();
      } catch {
        // already gone
      }
    });
    made.forEach((el) => el.remove());
    look?.(null);
  }
}
