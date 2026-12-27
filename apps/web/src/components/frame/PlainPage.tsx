import { groupColour } from "@kitty/core";
import type { ReactNode } from "react";
import { currentUser } from "@/lib/user";
import { Halves } from "./Halves";

/** A page from before the new look, in the new frame: its title on a plain band, and the rest as it was. It goes when the page gets its own look. */
export async function PlainPage({ title, back, group, children }: {
  title?: string;
  back?: string;
  /** The group it belongs to, for its colour. Without one it's sky. */
  group?: { id: string; colour?: string | null };
  children: ReactNode;
}) {
  return (
    <Halves colour={group ? groupColour(group).name : "sky"} user={await currentUser()} title={title} back={back} left={null}>
      <div className="space-y-4">{children}</div>
    </Halves>
  );
}
