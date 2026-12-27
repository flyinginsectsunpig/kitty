import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Face } from "@/components/ui/Face";
import { Icon } from "@/components/ui/Icon";
import type { SeatTag } from "@/lib/seating";
import { tagText, type Spot, type TableSize } from "@/lib/table-size";

/**
 * Someone at the table. `name` is their own, also for you: the table writes "You". With an `onClick` the seat is a button.
 * - `off`: left out, so it looks set aside. On a button, true or false also says it's a switch: in or out.
 * - `menu`: what's open beside the seat, and null while it's closed. Leave it out for a seat that has none.
 */
export type SeatView = { id: string; name: string; tag?: SeatTag; off?: boolean; onClick?: () => void; menu?: ReactNode };

export type Fold = { count: number; label: "everyone" | "more" | "fewer"; onClick: () => void };

/** The place of the people without a seat of their own, among the seats' ids. */
export const FOLD = "fold";

const MENU_WIDE = 282;

/** Where a place is, how big the table is, and how wide its words may get. */
type Where = { spot: Spot; size: TableSize; width: number };

export function Seat({ person: { id, name, tag, off, onClick, menu }, you, ...where }: { person: SeatView; you: boolean } & Where) {
  const called = you ? "You" : name;
  const colour = { owes: "text-(--owes)", owed: "text-(--owed)", plain: "text-(--muted)" };
  const button = onClick && {
    onClick,
    "aria-label": tag ? `${called}, ${tag.text}` : called,
    "aria-pressed": off === undefined ? undefined : !off,
    ...(menu !== undefined && { "aria-haspopup": "menu" as const, "aria-expanded": Boolean(menu) }),
  };
  return (
    <Place
      id={id}
      button={button}
      circle={`bg-(--card) shadow-[0_3px_10px_rgba(0,0,0,.13)] ${menu ? "ring-3 ring-[#ea580c]" : ""} ${off ? "opacity-45" : ""}`}
      face={<Face name={name} size={Math.round(48 * where.size.k)} />}
      words={
        <>
          <span title={called} className={`block truncate ${off ? "text-(--muted)" : ""}`}>{called}</span>
          {/* It may break before the amount, never inside it: an amount's own spaces don't break. */}
          {tag && <span className={`block text-balance tabular-nums ${off ? "text-(--muted)" : colour[tag.tone]}`} style={{ fontSize: tagText(where.size).small }}>{tag.text}</span>}
        </>
      }
      {...where}
    >
      {menu && <Beside {...where}>{menu}</Beside>}
    </Place>
  );
}

export function FoldSeat({ fold: { count, label, onClick }, ...where }: { fold: Fold } & Where) {
  const words = { everyone: "Everyone", more: "More", fewer: "Fewer" }[label];
  return (
    <Place
      id={FOLD}
      button={{ onClick, "aria-label": label === "fewer" ? words : `+${count} ${words}` }}
      circle="border-2 border-(--card) bg-[color-mix(in_srgb,var(--card)_55%,transparent)] group-hover:bg-(--card)"
      face={label === "fewer" ? <Icon name="minus" size={22} /> : <b className="font-semibold">+{count}</b>}
      words={words}
      {...where}
    />
  );
}

/** A circle on the table's edge with words under it. */
function Place({ id, button, circle, face, words, spot, size, width, children }: {
  id: string;
  button?: ButtonHTMLAttributes<HTMLButtonElement>;
  circle: string;
  face: ReactNode;
  words: ReactNode;
  children?: ReactNode;
} & Where) {
  const { name, pad } = tagText(size);
  const round = 64 * size.k;
  const inside = (
    <>
      <span className={`flex shrink-0 items-center justify-center rounded-full transition-transform duration-150 ${button ? "motion-safe:group-hover:scale-[1.06]" : ""} ${circle}`} style={{ width: round, height: round }}>
        {face}
      </span>
      <span className="rounded-xl bg-(--card) py-[3px] text-center leading-[1.3] shadow-[0_1px_4px_rgba(0,0,0,.12)]" style={{ maxWidth: width, paddingInline: pad, fontSize: name }}>
        {words}
      </span>
    </>
  );
  const column = "absolute left-0 flex w-max -translate-x-1/2 flex-col items-center gap-1 rounded-2xl font-semibold text-(--text)";
  return (
    <div data-seat={id} className={`absolute ${children ? "z-20" : "z-[4]"}`} style={{ left: spot.x, top: spot.y }}>
      {button ? (
        <button type="button" {...button} className={`group ${column}`} style={{ top: -round / 2 }}>
          {inside}
        </button>
      ) : (
        <div className={column} style={{ top: -round / 2 }}>
          {inside}
        </div>
      )}
      {children}
    </div>
  );
}

/**
 * Puts a seat's menu beside it, over the table, so it stays on the left half: it opens towards the middle, and upwards from the bottom of
 * the table. Where there's no space beside the seat it goes above it.
 */
function Beside({ spot, size, children }: Where & { children: ReactNode }) {
  const away = 32 * size.k + 18;
  const left = spot.x <= size.cx + 1;
  const fits = left ? spot.x + away + MENU_WIDE <= size.w + 16 : spot.x - away - MENU_WIDE >= -16;
  const down = spot.y <= size.cy;
  return (
    <div
      className="absolute [&>*]:relative!" // the place is settled here, so the menu itself only fills it
      style={{
        width: MENU_WIDE,
        ...(fits ? { [left ? "left" : "right"]: away, [down ? "top" : "bottom"]: down ? -Math.min(34, spot.y) : -away } : { left: Math.max(-MENU_WIDE / 2, -spot.x), bottom: away }),
      }}
    >
      {children}
    </div>
  );
}
