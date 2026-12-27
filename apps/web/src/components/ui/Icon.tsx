import { ICONS, type IconName } from "@kitty/core";

/** A small outline icon in the colour of the words beside it. Decoration: those words, or the button's label, say it. */
export function Icon({ name, size = 22 }: { name: IconName; size?: number }) {
  if (name === "paw") {
    return (
      <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className="shrink-0">
        <ellipse cx={5} cy={11} rx={2} ry={2.7} />
        <ellipse cx={9.3} cy={6.5} rx={2.2} ry={3} />
        <ellipse cx={14.7} cy={6.5} rx={2.2} ry={3} />
        <ellipse cx={19} cy={11} rx={2} ry={2.7} />
        <path d="M12 11.5c3 0 5.5 3 5.5 5.5 0 2-1.7 2.7-3.2 2.2-1.5-.5-3.1-.5-4.6 0-1.5.5-3.2-.2-3.2-2.2 0-2.5 2.5-5.5 5.5-5.5z" />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
      <path d={ICONS[name]} />
    </svg>
  );
}
