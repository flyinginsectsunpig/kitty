"use client";

import { GROUP_KINDS, groupDefaults, type GroupDefaults, type GroupKind } from "@kitty/core";
import { useId, useState } from "react";

/** What the picked kind changes, worded from the shared defaults so it can't drift from them. */
function blurb(d: GroupDefaults): string {
  const first = d.wording.sections[d.sections[0]!];
  return d.split.method === "equal"
    ? `${first} come first, and costs split equally.`
    : `${first} come first, and costs split by shares, with everyone's share shown before anything is confirmed.`;
}

/**
 * Table or Fridge for a new group: two tiles side by side, sent as the form's `kind`, and one line under them about the
 * picked one. Real radio buttons, so arrow keys move between them and keyboard focus shows on the tile.
 */
export function GroupKindPicker({ defaultValue = "casual" }: { defaultValue?: GroupKind }) {
  const [value, setValue] = useState<GroupKind>(defaultValue);
  const about = useId();
  return (
    <fieldset aria-describedby={about}>
      <legend className="label">Kind of group</legend>
      <div className="grid grid-cols-2 gap-3">
        {GROUP_KINDS.map((kind) => {
          const d = groupDefaults(kind);
          return (
            <label key={kind} className="block min-w-0 cursor-pointer">
              <input type="radio" name="kind" value={kind} checked={kind === value} onChange={() => setValue(kind)} className="peer sr-only" />
              <span className="flex h-full flex-col items-center gap-1 rounded-2xl border-2 border-stone-200 bg-white p-3 text-center peer-checked:border-brand-500 peer-checked:bg-brand-50 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500 peer-focus-visible:ring-offset-2 dark:border-stone-700 dark:bg-stone-900 dark:peer-checked:border-brand-500 dark:peer-checked:bg-stone-800 dark:peer-focus-visible:ring-offset-stone-950">
                {kind === "casual" ? <TableScene /> : <FridgeScene />}
                <span className="font-semibold">{d.wording.home}</span>
                <span className="text-sm text-stone-500 dark:text-stone-400">{d.wording.name}</span>
              </span>
            </label>
          );
        })}
      </div>
      <p id={about} aria-live="polite" className="mt-2 text-sm text-stone-600 dark:text-stone-400">{blurb(groupDefaults(value))}</p>
    </fieldset>
  );
}

const FAN = [-18, 0, 18];

/** Green felt in a wood rim, with a hand of cards fanned on it. A drawing only, hidden from screen readers. */
function TableScene() {
  return (
    <span aria-hidden="true" className="relative block h-14 w-full max-w-[7rem]">
      <span className="absolute inset-0 rounded-[50%] bg-[#8a5a32]" />
      <span className="absolute inset-[5px] rounded-[50%] bg-[#1f7a4c]" />
      {FAN.map((deg) => (
        <span
          key={deg}
          className="absolute left-1/2 top-1/2 -ml-2 -mt-3 h-6 w-4 rounded-[3px] border border-stone-300 bg-white"
          style={{ transform: `translateX(${deg / 2}px) rotate(${deg}deg)`, transformOrigin: "50% 100%" }}
        />
      ))}
    </span>
  );
}

/** A rounded retro fridge in mint: a door seam, handles, and notes held up by magnets. A drawing only. */
function FridgeScene() {
  return (
    <span aria-hidden="true" className="relative block h-14 w-11 overflow-hidden rounded-[10px] border border-[#5fb898] bg-[#a8e6cf]">
      <span className="absolute inset-x-0 top-5 h-0.5 bg-[#5fb898]" />
      <span className="absolute right-1 top-1 h-3 w-[3px] rounded-full bg-[#3f8f73]" />
      <span className="absolute right-1 top-7 h-4 w-[3px] rounded-full bg-[#3f8f73]" />
      <span className="absolute left-1.5 top-1 h-3 w-3.5 rotate-6 bg-[#fffbeb]" />
      <span className="absolute left-2.5 top-0.5 h-2 w-2 rounded-full bg-[#ef4444]" />
      <span className="absolute left-1.5 top-7 h-3.5 w-4 -rotate-3 bg-[#fef08a]" />
      <span className="absolute left-3 top-6 h-2 w-2 rounded-full bg-[#f59e0b]" />
    </span>
  );
}
