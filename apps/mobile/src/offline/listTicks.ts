import type { PlanResourceDetail } from "@kitty/core";

/**
 * Phase 4: list ticks made on this phone, waiting for the ledger. One record per item under the signed-in user's key
 * (`kitty:<userKey>:list-ticks`), holding only the state the person wants and the state they saw: never money, never
 * anything another account can read or send. Type-only imports and storage and transport passed in, so plain Node can
 * load this file as is.
 *
 * A replay reads each list once, as the ledger shows it to this user now, and applies a tick only while the item still
 * has the state the person saw, at that copy's board version: the ledger refuses it if the board moved meanwhile, and
 * then the ledger's state stands. Nothing is retried on its own; what's left waits for the next sync.
 */

/** The phone's storage primitives (./storage). */
export type TickStorage = {
  userPrefix(user: string): string;
  readJson<T>(key: string): Promise<T | null>;
  writeJson(key: string, value: unknown): Promise<void>;
  removeKeys(keys: readonly string[]): Promise<void>;
  keysWithPrefix(prefix: string): Promise<string[]>;
};

/** One tick request: its operation ID (the Idempotency-Key), the board version it expects, and the state to end in. */
export type TickBody = { id: string; version: number; ticked: boolean };

/** The two plan calls a replay makes, as @kitty/core's planResources makes them: failures reject with its PlanRequestError. */
export type TickTransport = {
  get(groupId: string, planId: string): Promise<PlanResourceDetail>;
  tick(groupId: string, planId: string, itemId: string, body: TickBody): Promise<PlanResourceDetail>;
};

/** A tap on a list item: the state wanted, and the item's state in the copy of the list the person was looking at. */
export type TickInput = { groupId: string; planId: string; itemId: string; ticked: boolean; observed: boolean };

export type QueuedTick = {
  groupId: string;
  planId: string;
  itemId: string;
  /** The state the person wants. */
  ticked: boolean;
  /** The item's state on the ledger this wish is based on: it's applied only while the ledger still shows this. */
  observed: boolean;
  /** The operation ID for this wish; a new one whenever the wish changes. */
  id: string;
  /** The last request sent for it, saved before it went: sent again as is, so a lost reply can't apply it twice. */
  sent: TickBody | null;
  createdAt: number;
};

/** A tick the replay let go: the item left the list, someone else changed it first, or the ledger refused it. */
export type TickDrop = { groupId: string; planId: string; itemId: string; reason: "gone" | "conflict" | "refused" };

export type ReplayResult = {
  /** Ticks the ledger accepted. */
  sent: number;
  /**
   * Each accepted tick that was still the person's wish when its answer came, with its operation ID and the state it set:
   * what Kitty's paw strike follows. One whose wish changed on the way isn't here (the newer wish still has to go).
   */
  confirmed: { groupId: string; planId: string; itemId: string; id: string; ticked: boolean }[];
  dropped: TickDrop[];
  /** Lists this user can no longer see: their ticks and cached copy are gone from the phone. */
  revoked: { groupId: string; planId: string }[];
  /** The newest copy of each list the replay read or changed, by listKey. */
  lists: Record<string, PlanResourceDetail>;
  /** Stopped early (no connection, or another account signed in): the rest waits for the next sync. */
  stopped: boolean;
};

export const listKey = (groupId: string, planId: string) => `${groupId}:${planId}`;
/** The ./cache name of a list's last copy. */
export const listCacheName = (groupId: string, planId: string) => `list:${listKey(groupId, planId)}`;

const filled = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isBody = (v: unknown): v is TickBody => {
  const b = v as TickBody | null;
  return typeof b === "object" && b !== null && filled(b.id) && Number.isInteger(b.version) && typeof b.ticked === "boolean";
};
const isTick = (v: unknown): v is QueuedTick => {
  const t = v as QueuedTick | null;
  return typeof t === "object" && t !== null && filled(t.groupId) && filled(t.planId) && filled(t.itemId) && filled(t.id) &&
    typeof t.ticked === "boolean" && typeof t.observed === "boolean" && (t.sent === null || isBody(t.sent)) && typeof t.createdAt === "number";
};

/**
 * What a failed call means here: no reply ("stop" the replay), no longer this user's list ("revoked"), not now ("wait":
 * the server is busy or out, the same request is still running, or a reply came back empty), the board moved
 * ("conflict") or a plain refusal with a code ("refused").
 */
type Outcome = "stop" | "revoked" | "wait" | "conflict" | "refused";
function outcome(error: unknown): Outcome {
  const e = (typeof error === "object" && error !== null ? error : {}) as { kind?: unknown; status?: unknown; code?: unknown };
  if (typeof e.kind !== "string" || e.kind === "network") return "stop";
  if (e.kind === "forbidden" || e.kind === "not-found") return "revoked";
  if (e.kind === "conflict") return e.code === "request_in_progress" ? "wait" : "conflict";
  const status = typeof e.status === "number" ? e.status : 0;
  return status >= 500 || status < 300 || status === 401 || status === 408 || status === 429 || !e.code ? "wait" : "refused";
}

type Snapshot = { version: number; items: { id: string; ticked: boolean }[]; applied: Set<string>; detail: PlanResourceDetail };
const snapshot = (detail: PlanResourceDetail): Snapshot => ({
  version: detail.version,
  items: detail.items ?? [],
  applied: new Set((detail.activity ?? []).map((e) => e.id)),
  detail,
});

const same = (t: QueuedTick, groupId: string, planId: string, itemId: string) =>
  t.groupId === groupId && t.planId === planId && t.itemId === itemId;
const put = (ticks: QueuedTick[], i: number, tick: QueuedTick | null) =>
  tick ? ticks.map((t, j) => (j === i ? tick : t)) : ticks.filter((_, j) => j !== i);

type Step = { send: TickBody } | { drop: TickDrop["reason"] } | null;

export function createListTicks({ storage, uuid, now = Date.now }: { storage: TickStorage; uuid: () => string; now?: () => number }) {
  if (typeof uuid !== "function") throw new TypeError("List ticks need a way to make operation IDs.");

  const keyOf = (user: string) => {
    if (!filled(user)) throw new TypeError("List ticks belong to a signed-in user.");
    return `${storage.userPrefix(user)}list-ticks`;
  };
  const newId = () => {
    const id = uuid();
    if (!filled(id)) throw new TypeError("A list tick needs an operation ID.");
    return id;
  };

  // Every change is a read-modify-write of the user's one record, so storage steps run one at a time.
  let chain: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = chain.then(fn, fn);
    chain = next.catch(() => {});
    return next;
  }

  async function read(user: string): Promise<QueuedTick[]> {
    const saved = await storage.readJson<unknown>(keyOf(user));
    return Array.isArray(saved) ? saved.filter(isTick) : []; // unreadable counts as empty, as the rest of offline storage does
  }

  /** Reads, changes and saves in one step: `change` returns the new list (the same array when nothing changed) and a result. */
  function mutate<T>(user: string, change: (ticks: QueuedTick[]) => [QueuedTick[], T]): Promise<T> {
    keyOf(user);
    return serial(async () => {
      const before = await read(user);
      const [after, result] = change(before);
      if (after !== before) await storage.writeJson(keyOf(user), after);
      return result;
    });
  }

  /** This user's waiting ticks, oldest first. */
  function pending(user: string): Promise<QueuedTick[]> {
    keyOf(user);
    return serial(() => read(user));
  }

  /**
   * Records a tap. The same wish again changes nothing; a wish back to what the ledger had drops the record, unless a
   * request for the old wish may already have landed (then the new wish must be sent too).
   */
  function tick(user: string, input: TickInput): Promise<void> {
    const { groupId, planId, itemId, ticked, observed } = input ?? ({} as TickInput);
    if (![groupId, planId, itemId].every(filled)) throw new TypeError("A list tick needs a group, a list and an item.");
    if (typeof ticked !== "boolean" || typeof observed !== "boolean") throw new TypeError("A list tick is ticked or not.");
    return mutate(user, (ticks) => {
      const i = ticks.findIndex((t) => same(t, groupId, planId, itemId));
      const held = ticks[i];
      if (!held) {
        if (ticked === observed) return [ticks, undefined];
        return [[...ticks, { groupId, planId, itemId, ticked, observed, id: newId(), sent: null, createdAt: now() }], undefined];
      }
      if (held.ticked === ticked) return [ticks, undefined];
      if (ticked === held.observed && !held.sent) return [put(ticks, i, null), undefined];
      return [put(ticks, i, { ...held, ticked, id: newId() }), undefined];
    });
  }

  /** Forgets a list (or with no planId, a whole group) this user can no longer see: queued ticks and cached copies. */
  async function purge(user: string, groupId: string, planId?: string): Promise<void> {
    if (!filled(groupId) || (planId !== undefined && !filled(planId))) throw new TypeError("Say which list to forget.");
    await mutate(user, (ticks) => {
      const kept = ticks.filter((t) => t.groupId !== groupId || (planId !== undefined && t.planId !== planId));
      return [kept.length === ticks.length ? ticks : kept, undefined];
    });
    const cache = `${storage.userPrefix(user)}cache:`;
    await storage.removeKeys(planId === undefined
      ? await storage.keysWithPrefix(`${cache}list:${groupId}:`)
      : [cache + listCacheName(groupId, planId)]);
  }

  /** Decides one item against the list as the ledger shows it, saving the request before it's sent. */
  function decide(user: string, groupId: string, planId: string, itemId: string, list: Snapshot): Promise<Step> {
    return mutate<Step>(user, (ticks) => {
      const i = ticks.findIndex((t) => same(t, groupId, planId, itemId));
      const held = ticks[i];
      if (!held) return [ticks, null];
      const item = list.items.find((x) => x.id === itemId);
      if (!item) return [put(ticks, i, null), { drop: "gone" }]; // taken off the list (a finished shop): the ledger wins
      if (item.ticked === held.ticked) return [put(ticks, i, null), null]; // already so
      let base = held;
      // The last request landed and they've changed their mind since: build on what it set.
      if (held.sent && item.ticked === held.sent.ticked) base = { ...held, observed: item.ticked, sent: null };
      if (base.sent) {
        // A request went out and no reply came; the ledger still shows the old state.
        if (list.applied.has(base.sent.id)) return [put(ticks, i, null), { drop: "conflict" }]; // it landed and someone undid it
        if (base.sent.version === list.version) return [ticks, { send: base.sent }]; // nothing moved: the very same request
        base = { ...base, id: newId(), sent: null }; // it never landed, and its key can't carry a new version
      }
      if (item.ticked !== base.observed) return [put(ticks, i, null), { drop: "conflict" }];
      const send = { id: base.id, version: list.version, ticked: base.ticked };
      return [put(ticks, i, { ...base, sent: send }), { send }];
    });
  }

  /**
   * The ledger applied `sent`: done (true), or, if the wish changed on the way, the base for the newer wish (false).
   */
  function settle(user: string, groupId: string, planId: string, itemId: string, sent: TickBody): Promise<boolean> {
    return mutate(user, (ticks) => {
      const i = ticks.findIndex((t) => same(t, groupId, planId, itemId));
      const held = ticks[i];
      if (!held) return [ticks, false];
      if (held.ticked === sent.ticked) return [put(ticks, i, null), true];
      return [put(ticks, i, { ...held, observed: sent.ticked, sent: null }), false];
    });
  }

  /** The ledger refused `sent` for good: the ledger's state stands. A newer wish stays, unless it's back to that state. */
  function refuse(user: string, groupId: string, planId: string, itemId: string, sent: TickBody): Promise<boolean> {
    return mutate(user, (ticks) => {
      const i = ticks.findIndex((t) => same(t, groupId, planId, itemId));
      const held = ticks[i];
      if (!held) return [ticks, false];
      if (held.id === sent.id) return [put(ticks, i, null), true];
      return [put(ticks, i, held.ticked === held.observed ? null : { ...held, sent: null }), false];
    });
  }

  async function pass(user: string, transport: TickTransport, active: () => boolean): Promise<ReplayResult> {
    const result: ReplayResult = { sent: 0, confirmed: [], dropped: [], revoked: [], lists: {}, stopped: false };
    const lists = new Map<string, { groupId: string; planId: string; items: string[] }>();
    for (const t of await pending(user)) {
      const key = listKey(t.groupId, t.planId);
      const list = lists.get(key) ?? { groupId: t.groupId, planId: t.planId, items: [] };
      list.items.push(t.itemId);
      lists.set(key, list);
    }
    const shut = new Set<string>(); // groups refused outright: their other lists went with them
    const revoke = async (groupId: string, planId: string, error: unknown) => {
      // Forbidden: not in the group any more. Not found: this list (or, for a removed member, its group) is gone.
      const forbidden = (error as { kind?: unknown }).kind === "forbidden";
      await purge(user, groupId, forbidden ? undefined : planId);
      if (forbidden) shut.add(groupId);
      result.revoked.push({ groupId, planId });
    };

    lists: for (const [key, { groupId, planId, items }] of lists) {
      if (shut.has(groupId)) continue;
      if (!active()) {
        result.stopped = true;
        break;
      }
      let list: Snapshot;
      try {
        list = snapshot(await transport.get(groupId, planId));
      } catch (e) {
        const o = outcome(e);
        if (o === "stop") {
          result.stopped = true;
          break;
        }
        if (o === "revoked") await revoke(groupId, planId, e);
        continue; // anything else waits for the next sync
      }
      result.lists[key] = list.detail;
      for (const itemId of items) {
        if (!active()) {
          result.stopped = true;
          break lists;
        }
        const step = await decide(user, groupId, planId, itemId, list);
        if (!step) continue;
        if ("drop" in step) {
          result.dropped.push({ groupId, planId, itemId, reason: step.drop });
          continue;
        }
        // The account may have changed while the decision was saved: the saved request waits for this user's next sync.
        if (!active()) {
          result.stopped = true;
          break lists;
        }
        let detail: PlanResourceDetail;
        try {
          detail = await transport.tick(groupId, planId, itemId, step.send);
        } catch (e) {
          const o = outcome(e);
          if (o === "stop") {
            result.stopped = true;
            break lists;
          }
          if (o === "revoked") await revoke(groupId, planId, e);
          if (o === "revoked" || o === "wait") continue lists;
          if (await refuse(user, groupId, planId, itemId, step.send)) result.dropped.push({ groupId, planId, itemId, reason: o });
          if (o === "conflict") continue lists; // this copy is out of date now: the rest waits for a fresh one
          continue;
        }
        if (await settle(user, groupId, planId, itemId, step.send)) {
          result.confirmed.push({ groupId, planId, itemId, id: step.send.id, ticked: step.send.ticked });
        }
        result.sent++;
        // A replayed reply can be older than the copy in hand: only ever move forward.
        if (detail.version > list.version) {
          list = snapshot(detail);
          result.lists[key] = detail;
        }
      }
    }
    return result;
  }

  // One replay at a time. Calls made while one runs share the single replay queued after it for the same user, which
  // reads the queue afresh: ticks made meanwhile are sent, and many triggers at once send each tick once. Another
  // user's call never joins it: it queues its own, so no one is handed another account's result.
  type Queued = { args: [string, TickTransport, () => boolean]; done: Promise<ReplayResult> };
  let running: Promise<unknown> = Promise.resolve();
  const queued = new Map<string, Queued>();

  /**
   * Sends this user's waiting ticks. `active` is asked before every request: once it says no (the account changed)
   * nothing more is sent for this user.
   */
  function replay(user: string, transport: TickTransport, active: () => boolean = () => true): Promise<ReplayResult> {
    keyOf(user);
    if (!transport || typeof transport.get !== "function" || typeof transport.tick !== "function") {
      throw new TypeError("A list replay needs a way to reach the ledger.");
    }
    const waiting = queued.get(user);
    if (waiting) {
      waiting.args = [user, transport, active];
      return waiting.done;
    }
    const slot: Queued = {
      args: [user, transport, active],
      // Runs once the replay before it has settled, by which time `slot` is the one waiting for this user.
      done: running.then(() => {
        if (queued.get(user) === slot) queued.delete(user);
        return pass(...slot.args);
      }),
    };
    queued.set(user, slot);
    running = slot.done.catch(() => {});
    return slot.done;
  }

  return { pending, tick, purge, replay };
}

export type ListTicks = ReturnType<typeof createListTicks>;
