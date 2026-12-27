import { faceLetter, faceTint } from "@kitty/core";
import type { CSSProperties } from "react";

/**
 * A name's first letter in a circle, in the same colours as in the app. Give it the person's own name, not "You": the
 * colours come from it. Decoration: the name is always written next to it, or on the button it's in.
 */
export function Face({ name, size }: { name: string; size: number }) {
  const { light, dark } = faceTint(name);
  const colours = { "--face": light.bg, "--letter": light.fg, "--letter-dark": dark.fg } as CSSProperties;
  return (
    <span
      aria-hidden="true"
      className="face inline-flex shrink-0 items-center justify-center rounded-full border border-(--line) font-bold leading-none"
      style={{ ...colours, width: size, height: size, fontSize: size * 0.42 }}
    >
      {faceLetter(name)}
    </span>
  );
}
