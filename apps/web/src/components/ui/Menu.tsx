"use client";

import type { IconName } from "@kitty/core";
import Link from "next/link";
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "./Icon";

/** A row in a menu: it either goes somewhere or does something. */
export type MenuItem = { label: string; icon?: IconName } & ({ href: string } | { onSelect: () => void });

/** Where a key takes you from row `at` of `count`: round and round with the arrows, or to either end. Null: not a key for moving. */
export function menuMove(key: string, at: number, count: number): number | null {
  if (count === 0) return null;
  switch (key) {
    case "ArrowDown":
      return (at + 1) % count;
    case "ArrowUp":
      return (at <= 0 ? count : at) - 1;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

/**
 * An open menu: draw it while it's open, inside something `relative`, and place it with `className`. It takes the focus
 * and gives it back to whatever had it, so the button that opens it must have the focus by then. Esc, Tab, a press
 * anywhere else and choosing a row all call `onClose`. `top` is drawn above the rows: who or what the menu is about.
 */
export function Menu({ label, items, onClose, top, className = "" }: { label: string; items: MenuItem[]; onClose: () => void; top?: ReactNode; className?: string }) {
  const menu = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const rows = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];

  useEffect(() => {
    opener.current ??= document.activeElement instanceof HTMLElement ? document.activeElement : null; // React may run this twice
    rows()[0]?.focus();
  }, []);

  useEffect(() => {
    const pressed = (e: PointerEvent) => {
      // A press on the opener isn't "anywhere else": its own click closes the menu, and would open it again if this had.
      if (e.target instanceof Node && !menu.current?.contains(e.target) && !opener.current?.contains(e.target)) onClose();
    };
    document.addEventListener("pointerdown", pressed);
    return () => document.removeEventListener("pointerdown", pressed);
  }, [onClose]);

  const close = () => {
    opener.current?.focus();
    onClose();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Tab") return close(); // the browser then moves on from the button, as if the menu hadn't been there
    if (e.key === "Escape") {
      e.stopPropagation(); // closes this, not whatever it's in
      return close();
    }
    const all = rows();
    const to = menuMove(e.key, all.indexOf(document.activeElement as HTMLElement), all.length);
    if (to === null) return;
    e.preventDefault();
    all[to]!.focus();
  };

  const row = "flex min-h-[42px] w-full items-center gap-[11px] rounded-xl px-[11px] text-left font-semibold hover:bg-(--subtle) focus-visible:bg-(--subtle) [&>svg]:text-(--link)";
  return (
    <div className={`absolute z-30 rounded-[18px] border border-(--line) bg-(--card) p-[7px] text-(--text) shadow-[0_14px_36px_rgba(0,0,0,.2)] ${className}`}>
      {top && <div className="mb-[5px] border-b border-(--line) px-[11px] pt-2 pb-2.5">{top}</div>}
      <div ref={menu} role="menu" aria-label={label} onKeyDown={onKeyDown}>
        {items.map((item) => {
          const words = (
            <>
              {item.icon && <Icon name={item.icon} size={20} />}
              <span>{item.label}</span>
            </>
          );
          return "href" in item ? (
            <Link key={item.label} href={item.href} role="menuitem" tabIndex={-1} className={row} onClick={close}>
              {words}
            </Link>
          ) : (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className={row}
              onClick={() => {
                close();
                item.onSelect();
              }}
            >
              {words}
            </button>
          );
        })}
      </div>
    </div>
  );
}
