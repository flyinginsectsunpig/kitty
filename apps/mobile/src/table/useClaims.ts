import type { LedgerProblem } from "@kitty/api-client";
import { errorMessage, type TableSession } from "@kitty/core";
import { useCallback, useMemo, useRef, useState } from "react";
import { useLedger } from "../ledger";

type Options = { groupId: string; session: TableSession; myName: string; apply: (s: TableSession) => void; refresh: () => void; onError: (message: string | null) => void };

/**
 * Taking lines. A paw shows the moment it's tapped, over what the server last said, and comes off again if it didn't
 * save. Taps are sent one after another, so the last tap on a line is the one that counts.
 */
export function useClaims({ groupId, session, myName, apply, refresh, onError }: Options) {
  const ledger = useLedger();
  const [taps, setTaps] = useState<ReadonlyMap<string, boolean>>(new Map());
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const waiting = useRef(0);
  const missed = useRef(false); // one of the taps now on their way didn't save
  const latestTap = useRef(new Map<string, symbol>());
  const sessionId = session.id;

  const claim = useCallback(
    (itemId: string, on: boolean): Promise<boolean> => {
      const tap = Symbol();
      latestTap.current.set(itemId, tap);
      if (waiting.current === 0) missed.current = false;
      waiting.current += 1;
      onError(null);
      setTaps((t) => new Map(t).set(itemId, on));

      const send = async (): Promise<boolean> => {
        const path = { params: { path: { groupId, sessionId, itemId } } };
        let problem: string | null = null;
        try {
          const r = on
            ? await ledger.PUT("/groups/{groupId}/table-sessions/{sessionId}/items/{itemId}/claim", path)
            : await ledger.DELETE("/groups/{groupId}/table-sessions/{sessionId}/items/{itemId}/claim", path);
          if (!r.response.ok) problem = (r.error as LedgerProblem | undefined)?.code ?? "unexpected";
        } catch {
          problem = "network";
        }
        if (problem) {
          missed.current = true;
          onError(errorMessage(problem));
        }
        // A tap answers with nothing, so ask for the bill, once, after the last of them. Then the taps aren't needed.
        if (waiting.current === 1) {
          const now = await ledger.GET("/groups/{groupId}/table-sessions/{sessionId}", { params: { path: { groupId, sessionId } } }).catch(() => null);
          if (now?.data) apply(now.data);
          else refresh();
        }
        waiting.current -= 1;
        if (waiting.current === 0) setTaps(new Map());
        else if (problem && latestTap.current.get(itemId) === tap) setTaps((t) => new Map([...t].filter(([id]) => id !== itemId)));
        return problem === null;
      };
      const sent = queue.current.then(send);
      queue.current = sent;
      return sent;
    },
    [ledger, groupId, sessionId, apply, refresh, onError],
  );

  const shown = useMemo(() => (taps.size === 0 ? session : { ...session, items: session.items.map((i) => withTap(i, taps.get(i.id), session.viewer, myName)) }), [session, taps, myName]);
  /** Waits for the taps still on their way: true when all of those were saved. */
  const settled = useCallback(async (): Promise<boolean> => {
    if (waiting.current === 0) return true;
    await queue.current;
    return !missed.current;
  }, []);
  return { session: shown, claim, settled };
}

function withTap(item: TableSession["items"][number], on: boolean | undefined, me: TableSession["viewer"], myName: string): TableSession["items"][number] {
  if (on === undefined || on === item.claimants.some((c) => c.id === me.id)) return item;
  const others = item.claimants.filter((c) => c.id !== me.id);
  return { ...item, claimants: on ? [...others, { kind: me.kind, id: me.id, displayName: myName }] : others };
}
