"use client";

import { errorMessage } from "@kitty/core";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { useScene } from "@/components/group/scene-context";
import { createSaver, type SaverState } from "@/lib/saver";

/**
 * Saving from a form in a group's layout; the logic is `createSaver` in lib/saver.ts. `save(send)` sends once at a time, keeps the
 * Idempotency-Key while the last try may have gone through, holds the table's figures until it's over, gives up after 30 s (as lost: the
 * person can press again, the page is drawn again) and returns what was saved, or null with `error` in words.
 *
 * `send(key, signal)` calls the action. A form leaves its note inside `send`, before it returns, and only while `!signal.aborted`:
 *
 *   const done = await save(async (key, signal) => { const r = await saveThing(withKey(form, key)); if (r.ok && !signal.aborted) notes.leave(groupId, {...}); return r; });
 */
export function useSave(): SaverState & { save: ReturnType<typeof createSaver>["save"] } {
  const { hold, release } = useScene();
  const router = useRouter();
  const [state, setState] = useState<SaverState>({ busy: false });
  const saver = useRef<ReturnType<typeof createSaver>>(null);
  saver.current ??= createSaver({
    hold,
    release,
    refresh: () => router.refresh(),
    fresh: () => crypto.randomUUID(),
    changed: setState,
    describe: (code) => errorMessage(code) ?? undefined,
  });
  return { ...state, save: saver.current.save };
}
