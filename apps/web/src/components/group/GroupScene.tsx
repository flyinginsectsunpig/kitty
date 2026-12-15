"use client";

import { debtRows, groupColour, standing as standingOf, type Standing } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { Halves } from "@/components/frame/Halves";
import type { User } from "@/components/frame/AccountMenu";
import type { FrameMessage } from "@/components/frame/Message";
import { PlainEntry } from "@/components/PlainEntry";
import { Figure, Line, Title } from "@/components/table/Middle";
import type { SeatView } from "@/components/table/Seat";
import { Table, type TableHandle } from "@/components/table/Table";
import { Face } from "@/components/ui/Face";
import { Icon } from "@/components/ui/Icon";
import { useWide } from "@/hooks/useWide";
import { balanceTag, seating } from "@/lib/seating";
import type { SceneData } from "@/lib/scene";
import { SceneContext, type Scene } from "./scene-context";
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
export function GroupScene({ data, user, children }: { data: SceneData; user: User | null; children: ReactNode }) {
  const { group, meId, balances, hasExpenses } = data;
  const router = useRouter();
  const wide = useWide();
  const [room, setRoom] = useState(5);
  const [open, setOpen] = useState(false);
  const [pointing, setPointing] = useState<{ shares: Map<string, number>; currency: string } | null>(null);
  const [over, setOver] = useState<{ middle: ReactNode; all: boolean } | null>(null);
  const [lookId, setLookId] = useState<string | null>(null);
  const [message, setMessage] = useState<FrameMessage | null>(null);
  const clearMessage = useRef<ReturnType<typeof setTimeout>>(undefined);
  const handle = useRef<TableHandle | null>(null);

  const scene = useMemo<Scene>(
    () => ({
      data,
      point: (shares, currency = group.baseCurrency) => setPointing(shares ? { shares: new Map(shares.map((s) => [s.memberId, s.minor])), currency } : null),
      table: setOver,
      look: setLookId,
      say: (text, tone = "good") => {
        clearTimeout(clearMessage.current);
        setMessage({ text, tone });
        clearMessage.current = setTimeout(() => setMessage(null), MESSAGE_FOR_MS);
      },
    }),
    [data, group.baseCurrency],
  );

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
      off: pointing ? share === undefined : undefined,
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

  const middle = over?.middle ?? <AnswerMiddle groupId={group.id} standing={standing} />;
  const debts = debtRows({ balances, meId, nameOf, standing });
  const converted = balances.converted;
  const myConverted = converted?.members.find((m) => m.memberId === meId)?.netMinor ?? 0;

  const links = (
    <div className="grid grid-cols-3 gap-2">
      <Link href={`/groups/${group.id}/table/new`} className="quiet text-sm"><Icon name="table" size={18} />Split a bill</Link>
      <Link href={`/groups/${group.id}/roulette`} className="quiet text-sm"><Icon name="dice" size={18} />Who pays?</Link>
      <Link href={`/groups/${group.id}/wrapped`} className="quiet text-sm"><Icon name="gift" size={18} />Wrapped</Link>
    </div>
  );
  const tell = <PlainEntry groupId={group.id} />;

  const left = (
    <>
      <div className="wide:hidden">
        <Phone standing={standing} groupId={group.id} />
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
          cat={standing.kind === "nothing" ? "box" : standing.kind === "allSquare" ? "asleep" : "awake"}
          lookAt={lookId}
        />
        {converted && (
          <p className="on-table shrink-0 text-center text-xs text-(--muted)">
            About {converted.currency} in total{myConverted !== 0 && `: you ${myConverted > 0 ? "get back" : "owe"} about ${formatMoney(Math.abs(myConverted), converted.currency)}`}.
            {converted.excludedCount > 0 && ` ${converted.excludedCount} older ${converted.excludedCount === 1 ? "expense has" : "expenses have"} no rate yet.`}
          </p>
        )}
        <div className="max-h-[42%] shrink-0 space-y-2 overflow-y-auto">
          {wide && tell}
          {links}
        </div>
      </div>
    </>
  );

  return (
    <SceneContext.Provider value={scene}>
      <Halves colour={groupColour(group).name} user={user} title={group.name} back="/groups" tabs={<Tabs groupId={group.id} />} message={message} left={left}>
        {!wide && (
          <div className="mb-4 space-y-4">
            <section className="panel space-y-2">
              {debts.length === 0 ? (
                <p className="text-(--muted)">{standing.kind === "nothing" ? "Nothing to settle yet." : "Nobody owes anybody anything."}</p>
              ) : (
                <ul className="divide-y divide-(--line)">
                  {debts.map((d) => (
                    <li key={d.key} className="flex items-center gap-3 py-2">
                      <Face name={d.name} size={28} />
                      <span className="min-w-0 flex-1 truncate">{d.text}</span>
                      <span className="shrink-0 font-semibold tabular-nums">{d.amount}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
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
function Phone({ standing, groupId }: { standing: Standing; groupId: string }) {
  const { lines, title, under, kind } = standing;
  return (
    <div className="mt-3 space-y-1">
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
