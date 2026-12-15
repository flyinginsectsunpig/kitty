"use client";

import { errorMessage } from "@kitty/core";
import { useRef, useState } from "react";
import { useScene } from "@/components/group/scene-context";
import { nextKey, type Saved } from "@/lib/saved";

/**
 * Saving from a form in a group's layout. `save` sends once at a time (a second press while one is on its way does nothing), keeps the
 * Idempotency-Key while the last reply may have been lost, and holds the table's figures until the save is over. A form leaves its note
 * inside `send`, before it returns, so the cat is already acting it out when the hold is let go:
 *
 *   const saved = await save(async (key) => { const r = await saveThing(withKey(form, key)); if (r.ok) notes.leave(groupId, {...}); return r; });
 *
 * It returns what was saved, or null with `error` set in words.
 */
export function useSave() {
  const { hold, release } = useScene();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const key = useRef<string>(null);
  const sending = useRef(false);

  async function save<T>(send: (key: string) => Promise<Saved<T>>): Promise<T | null> {
    if (sending.current) return null;
    sending.current = true;
    setBusy(true);
    setError(undefined);
    hold();
    key.current ??= crypto.randomUUID();
    let result: Saved<T> | "lost" = "lost";
    try {
      result = await send(key.current);
    } catch {
      // The reply never came: it may or may not have been saved.
    } finally {
      release();
      sending.current = false;
      setBusy(false);
    }
    key.current = nextKey(key.current, result, () => crypto.randomUUID());
    if (result === "lost") {
      setError("Couldn't reach Kitty. Press again: it won't be saved twice.");
      return null;
    }
    if (!result.ok) {
      setError(errorMessage(result.error) ?? undefined);
      return null;
    }
    return result.data;
  }

  return { busy, error, save };
}
