"use client";

import { debtRows, groupColour, standing as standingOf, type Standing } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Fragment, useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { Halves } from "@/components/frame/Halves";
import type { User } from "@/components/frame/AccountMenu";
import type { FrameMessage } from "@/components/frame/Message";
import { PlainEntry } from "@/components/PlainEntry";
import { Fridge } from "@/components/plans/Fridge";
import { Figure, Line, Title } from "@/components/table/Middle";
import type { SeatView } from "@/components/table/Seat";
import { play } from "@/components/table/moments";
import { Table, type TableHandle } from "@/components/table/Table";
import { Face } from "@/components/ui/Face";
import { Icon } from "@/components/ui/Icon";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { useWide } from "@/hooks/useWide";
import { notes, steps } from "@/lib/moments";
import { convertedLine } from "@/lib/converted";
import { balanceTag, seating } from "@/lib/seating";
import { planQuery } from "@/lib/plan-feed";
import { onPlans, sceneReducer, showsFridge, type SceneData } from "@/lib/scene";
import { SceneContext, type Scene, type TableOver } from "./scene-context";
import { Tabs } from "./Tabs";

const MESSAGE_FOR_MS = 6000;

/** What the table's middle says: where you stand, and the one button that goes with it. Nothing in it is wider than the space between the seats. */
export function AnswerMiddle({ groupId, standing }: { groupId: string; standing: Standing }) {
  const { kind, lines, title, under } = standing;
  const button = kind === "nothing" ? { href: "expenses/new", text: "Add the first expense" } : lines.length > 0 ? { href: "settle", text: "Settle up" } : null;
  return (
    <>
      {lines.map((l) => (
        <Fragment key={`${l.label}${l.amount}`}>
          <Line>{l.label}</Line>
          <Figure tone={l.tone} of={lines.length}>{l.amount}</Figure>
        </Fragment>
      ))}
      {title && <Title>{title}</Title>}
      {under && <Line>{under}</Line>}
      {button && (
        <Link href={`/groups/${groupId}/${button.href}`} className="go px-3 text-sm leading-tight">
          {button.text}
        </Link>
      )}
    </>
  );
}

/** The group's pages in one frame: the table on the left, which stays while the tabs change, and the page on the right. */
export function GroupScene({ data: latest, user, children }: { data: SceneData; user: User | null; children: ReactNode }) {
  // What's shown can be older than what the server last said, while a save is on its way or the cat acts it out.
  const [state, dispatch] = useReducer(sceneReducer, latest, (d) => ({ shown: d, latest: d, holds: 0, playing: null }));
  const data = state.shown;
  const { group, meId, balances, hasExpenses } = data;
  const router = useRouter();
  const pathname = usePathname();
  const selectedPlan = planQuery(useSearchParams().get("plan"));
  const wide = useWide();
  const still = useReducedMotion();
  const [room, setRoom] = useState(5);
  const [open, setOpen] = useState(false);
  const [pointing, setPointing] = useState<{ shares: Map<string, number>; currency: string } | null>(null);
  const [over, setOver] = useState<TableOver | null>(null);
  const [lookId, setLookId] = useState<string | null>(null);
  const [coin, setCoin] = useState<string | null>(null);
  const [message, setMessage] = useState<FrameMessage | null>(null);
  const clearMessage = useRef<ReturnType<typeof setTimeout>>(undefined);
  const handle = useRef<TableHandle | null>(null);

  const show = useCallback((text: string, tone: "good" | "bad" = "good", spoken?: string) => {
    clearTimeout(clearMessage.current);
    setMessage({ text, tone, spoken });
    clearMessage.current = setTimeout(() => setMessage(null), MESSAGE_FOR_MS);
  }, []);

  const baseCurrency = group.baseCurrency;
  const point = useCallback<Scene["point"]>(
    (shares, currency = baseCurrency) => setPointing(shares ? { shares: new Map(shares.map((s) => [s.memberId, s.minor])), currency } : null),
    [baseCurrency],
  );

  const scene = useMemo<Scene>(
    () => ({
      data,
      point,
      table: setOver,
      look: setLookId,
      say: (text, tone) => show(text, tone),
      hold: () => dispatch({ type: "hold" }),
      release: () => dispatch({ type: "release" }),
    }),
    [data, point, show],
  );

  useEffect(() => dispatch({ type: "data", data: latest }), [latest]);

  // What a save left for this group: it plays, however it got here.
  useEffect(() => {
    const take = () => {
      const note = notes.take(group.id);
      if (note) dispatch({ type: "play", note });
    };
    take();
    return notes.subscribe(take);
  }, [group.id]);

  // Acting a note out. It starts once the figures it ends on have arrived (or a moment has passed without them), says its message
  // with the new balance, and however it ends, the latest figures show.
  const now = useRef({ state, wide, show, still });
  now.current = { state, wide, show, still };
  useEffect(() => {
    const note = state.playing;
    if (!note) return;
    const stop = new AbortController();
    const before = now.current.state.shown;
    void (async () => {
      for (let waited = 0; waited < 600 && now.current.state.latest === before && !stop.signal.aborted; waited += 60) await new Promise((r) => setTimeout(r, 60));
      if (stop.signal.aborted) return;
      const after = now.current.state.latest;
      const [was, is] = [before, after].map((d) => standingOf({ balances: d.balances, baseCurrency: d.group.baseCurrency, meId: d.meId, nameOf: (id) => d.group.members.find((m) => m.id === id)?.displayName ?? "Someone", hasExpenses: d.hasExpenses }));
      now.current.show(note.message, "good", is!.spoken);
      if (note.moment && now.current.wide && handle.current) await play(handle.current, steps(note.moment, was!.kind, is!.kind), note.moment, stop.signal, setLookId);
      // A phone has no table: a coin drops onto the answer in the colour band.
      else if (note.moment?.kind === "expense" && !now.current.wide && !now.current.still) {
        setCoin(formatMoney(note.moment.shares.reduce((sum, s) => sum + s.minor, 0), note.moment.currency));
        await new Promise((r) => setTimeout(r, 1000));
      }
    })()
      .catch(() => undefined)
      .finally(() => {
        setCoin(null);
        if (!stop.signal.aborted) dispatch({ type: "done" });
      });
    return () => stop.abort();
  }, [state.playing]);

  const names = useMemo(() => new Map(group.members.map((m) => [m.id, m.displayName])), [group.members]);
  const nameOf = useCallback((id: string) => names.get(id) ?? "Someone", [names]);
  const standing = useMemo(
    () => standingOf({ balances, baseCurrency: group.baseCurrency, meId, nameOf, hasExpenses }),
    [balances, group.baseCurrency, meId, nameOf, hasExpenses],
  );

  const memberIds = group.members.map((m) => m.id);
  const seated = seating({ memberIds, meId, balances, baseCurrency: group.baseCurrency, room, open, all: over?.all ?? false });
  const closed = seating({ memberIds, meId, balances, baseCurrency: group.baseCurrency, room, open: false, all: over?.all ?? false });
  const seats: SeatView[] = seated.seats.map((id) => {
    const share = pointing?.shares.get(id);
    return {
      id,
      name: nameOf(id),
      off: over?.toggle ? !over.included?.includes(id) : pointing ? share === undefined : undefined,
      onClick: over?.toggle ? () => over.toggle!(id) : undefined,
      tag: pointing ? (share === undefined ? undefined : { text: formatMoney(share, pointing.currency), tone: "plain" as const }) : balanceTag({ balances, memberId: id, meId, baseCurrency: group.baseCurrency }),
    };
  });
  // "Fewer" takes a place itself, so it's offered only when there's one to spare.
  const fold =
    seated.folded > 0
      ? { count: seated.folded, label: seated.label!, onClick: seated.label === "more" ? () => router.push(`/groups/${group.id}/members`) : () => setOpen(true) }
      : open && closed.folded > 0 && seated.seats.length < room
        ? { count: 0, label: "fewer" as const, onClick: () => setOpen(false) }
        : null;

  // Before anything is dealt, the words fade out, so a slip never lies over a figure.
  const dealing = Boolean(state.playing?.moment) && wide && !still;
  const middle = (
    <div className={`transition-opacity duration-200 ${dealing ? "opacity-0" : ""}`}>{over?.middle ?? <AnswerMiddle groupId={group.id} standing={standing} />}</div>
  );
  const popped = state.playing?.moment?.kind === "expense" && standing.kind === "nothing";
  const debts = debtRows({ balances, meId, nameOf, standing });
  const convertedText = convertedLine(balances, group.baseCurrency, meId);

  const links = (
    <div className="grid grid-cols-3 gap-2">
      <Link href={`/groups/${group.id}/table/new`} className="quiet text-sm"><Icon name="table" size={18} />Split a bill</Link>
      <Link href={`/groups/${group.id}/roulette`} className="quiet text-sm"><Icon name="dice" size={18} />Who pays?</Link>
      <Link href={`/groups/${group.id}/wrapped`} className="quiet text-sm"><Icon name="gift" size={18} />Wrapped</Link>
    </div>
  );
  const tell = <PlainEntry groupId={group.id} />;
  const plansTab = onPlans(pathname, group.id);

  // A household's Plans tab has its fridge where the table is. On a phone it's at the top, and makes way for a plan's details.
  const left = showsFridge(data, pathname) && data.fridge ? (
    <div className={`mt-3 wide:-mx-2 wide:min-h-0 wide:flex-1 wide:overflow-y-auto wide:px-2 ${selectedPlan ? "hidden wide:block" : ""}`}>
      <Fridge rows={data.fridge.rows} error={data.fridge.error} selected={selectedPlan} groupName={group.name} retryHref={`/groups/${group.id}/planning`} />
    </div>
  ) : (
    <>
      <div className="wide:hidden">
        <Phone standing={standing} groupId={group.id} coin={coin} />
      </div>
      <div className="hidden min-h-0 flex-1 flex-col gap-2 wide:flex">
        <Table
          ref={(t) => {
            handle.current = t;
            if (t) setRoom(t.size.room);
          }}
          seats={seats}
          fold={fold}
          middle={middle}
          cat={standing.kind === "nothing" && !popped ? "box" : standing.kind === "allSquare" ? "asleep" : "awake"}
          lookAt={lookId}
        />
        {convertedText && <p className="on-table shrink-0 text-center text-xs text-(--muted)">{convertedText}</p>}
        <div className="max-h-[42%] shrink-0 space-y-2 overflow-y-auto">
          {wide && tell}
          {links}
        </div>
      </div>
    </>
  );

  return (
    <SceneContext.Provider value={scene}>
      <Halves colour={groupColour(group).name} user={user} title={group.name} back="/groups" tabs={<Tabs groupId={group.id} kind={group.kind} />} message={message} left={left}>
        {/* A form has the page to itself on a phone, and so do the plans. */}
        {!wide && !over && !plansTab && (
          <div className="mb-4 space-y-4">
            {/* A square group says so; an "owe"/"owed" group with nothing left to list has already said it all above. */}
            {(debts.length > 0 || standing.kind === "nothing" || standing.kind === "square" || standing.kind === "allSquare") && (
              <section className="panel p-0">
                {debts.length === 0 ? (
                  <p className="px-4 py-3 text-(--muted)">{standing.kind === "nothing" ? "Nothing to settle yet." : "Nobody owes anybody anything."}</p>
                ) : (
                  <ul className="divide-y divide-(--line)">
                    {debts.map((d) => (
                      <li key={d.key} className="flex items-center gap-3 px-4 py-3">
                        <Face name={d.name} size={28} />
                        <span className="min-w-0 flex-1 truncate">{d.text}</span>
                        <span className="shrink-0 font-semibold tabular-nums">{d.amount}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
            {tell}
            {links}
          </div>
        )}
        {children}
      </Halves>
    </SceneContext.Provider>
  );
}

/** The answer on the colour of a phone's top, in place of the table. */
function Phone({ standing, groupId, coin }: { standing: Standing; groupId: string; coin: string | null }) {
  const { lines, title, under, kind } = standing;
  return (
    <div className="relative mt-3 space-y-1">
      {coin && (
        <span aria-hidden="true" className="coin-drop absolute top-0 right-0 flex size-16 items-center justify-center rounded-full border-[5px] border-[#ea580c] bg-(--card) text-xs font-bold tabular-nums">
          {coin}
        </span>
      )}
      {lines.map((l) => (
        <div key={`${l.label}${l.amount}`}>
          <p className="text-sm font-semibold text-(--muted)">{l.label}</p>
          <p className={`text-[34px] leading-[1.1] font-bold tracking-[-.03em] tabular-nums ${l.tone === "owes" ? "text-(--owes)" : "text-(--owed)"}`}>{l.amount}</p>
        </div>
      ))}
      {title && <p className="text-[26px] leading-[1.15] font-bold tracking-[-.02em]">{title}</p>}
      {under && <p className="text-sm font-semibold text-(--muted)">{under}</p>}
      {(lines.length > 0 || kind === "nothing") && (
        <Link href={`/groups/${groupId}/${kind === "nothing" ? "expenses/new" : "settle"}`} className="go mt-2">
          {kind === "nothing" ? "Add the first expense" : "Settle up"}
        </Link>
      )}
    </div>
  );
}
