import { READ_TIMEOUT_MS, RECOVERY_MS, type TableSession } from "@kitty/core";
import { art } from "@kitty/core/art";
import { act, Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { HostTable } from "@/components/table/HostTable";
import { Figure, Line, Title } from "@/components/table/Middle";
import type { SeatView } from "@/components/table/Seat";
import { Table } from "@/components/table/Table";
import { eyesTowards } from "@/components/table/TableCat";
import { useTableSession } from "@/hooks/useTableSession";

type Change = { version: number; status: string };
const live = vi.hoisted(() => ({
  read: vi.fn<(signal: AbortSignal) => Promise<unknown>>(),
  hubs: [] as { stopped: boolean; lose: () => void; reconnect: () => void; announce: (e: { version: number; status: string }) => void }[],
}));
type Answer = { session: TableSession | null; error: string | null };
const table = vi.hoisted(() => ({
  transition: vi.fn<(group: string, session: string, to: "lock" | "unlock" | "cancel") => Promise<Answer>>(),
  confirmTable: vi.fn<(group: string, session: string, expectedVersion: number) => Promise<Answer>>(),
  mapGuest: vi.fn<(group: string, session: string, guest: string, member: string | null, name: string | null) => Promise<Answer & { member: null }>>(),
}));
vi.mock("@/app/t/[sessionId]/actions", () => ({}));
vi.mock("@/app/groups/[id]/table/actions", () => ({ ...table, saveItems: vi.fn(), saveTip: vi.fn() }));
vi.mock("@/app/groups/[id]/table/scan-actions", () => ({}));
vi.mock("@/lib/table-client", () => ({ fetchTableState: (_id: string, _group: string | null, _fetch: unknown, signal: AbortSignal) => live.read(signal), fetchListenToken: async () => "listen-1" }));
vi.mock("@microsoft/signalr", () => ({
  LogLevel: { Warning: 3 },
  HubConnectionBuilder: class {
    withUrl() { return this; }
    withAutomaticReconnect() { return this; }
    configureLogging() { return this; }
    build() {
      const hub = {
        stopped: false,
        lose: () => {},
        reconnect: () => {},
        announce: (_: Change) => {},
        start: async () => {},
        stop: async () => void (hub.stopped = true),
        invoke: async () => {},
        on: (_: string, cb: (e: Change) => void) => void (hub.announce = cb),
        onreconnecting: (cb: () => void) => void (hub.lose = cb),
        onreconnected: (cb: () => void) => void (hub.reconnect = cb),
        onclose: () => {},
      };
      live.hubs.push(hub);
      return hub;
    }
  },
}));

const LONG = "Wilhelmina-Alexandrina van der Westhuizen"; // 41 letters
const noop = () => {};
const seats: SeatView[] = [
  { id: "t", name: "Thandi", tag: { text: "owe R 2 240,00", tone: "owes" }, onClick: noop },
  { id: "s", name: "Sipho", tag: { text: "is owed R 4 680,00", tone: "owed" }, onClick: noop },
  { id: "w", name: LONG, tag: { text: "owes R 2 440,00", tone: "owes" }, onClick: noop },
  { id: "m", name: "Megan", onClick: noop },
];
const draw = (over: Partial<Parameters<typeof Table>[0]> = {}) => renderToStaticMarkup(<Table seats={seats} fold={null} middle={<p>You owe</p>} cat="awake" lookAt={null} {...over} />);
const words = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
/** The markup from a seat's element up to the next one's. */
const seat = (markup: string, id: string) => markup.split("data-seat=").find((part) => part.startsWith(`"${id}"`))!;

test("each person's name and what they owe or are owed, and only the name when square", () => {
  const markup = draw();
  expect(words(seat(markup, "w"))).toContain(`${LONG} owes R 2 440,00`);
  expect(words(seat(markup, "s"))).toContain("Sipho is owed R 4 680,00");
  expect(words(seat(markup, "m"))).toMatch(/ M Megan$/);
  expect(seat(markup, "w")).toContain("text-(--owes)");
  expect(seat(markup, "s")).toContain("text-(--owed)");
});

test("your own seat says You, with your own letter", () => {
  const mine = words(seat(draw(), "t"));
  expect(mine).toContain("T You owe R 2 240,00");
  expect(mine).not.toContain("Thandi");
});

test("a long name is cut, and is whole in the label", () => {
  const long = seat(draw(), "w");
  expect(long).toMatch(new RegExp(`class="[^"]*truncate[^"]*"[^>]*>${LONG}<`));
  expect(long).toContain(`aria-label="${LONG}, owes R 2 440,00"`);
  expect(long).toContain(`title="${LONG}"`);
});

test("the cat comes before the seats, hidden from a screen reader; then you, then the others clockwise, then the fold", () => {
  const markup = draw({ fold: { count: 2, label: "everyone", onClick: noop } });
  expect(markup).toMatch(/<div aria-hidden="true"[^>]*data-cat="awake"/);
  expect(markup.indexOf("data-cat")).toBeLessThan(markup.indexOf("data-seat"));
  expect([...markup.matchAll(/data-seat="([^"]*)"/g)].map((m) => m[1])).toEqual(["t", "s", "w", "m", "fold"]);
});

test("the place the others share", () => {
  const fold = (label: "everyone" | "more" | "fewer", count: number) => seat(draw({ fold: { count, label, onClick: noop } }), "fold");
  expect(fold("everyone", 2)).toContain('aria-label="+2 Everyone"');
  expect(words(fold("everyone", 2))).toContain("+2 Everyone");
  expect(words(fold("more", 3))).toContain("+3 More");
  expect(words(fold("fewer", 0))).toMatch(/Fewer$/);
  expect(draw()).not.toContain('data-seat="fold"');
});

test("a seat is a button only when it does something", () => {
  expect(draw().match(/<button/g)).toHaveLength(4);
  expect(draw({ seats: seats.map(({ onClick: _, ...rest }) => rest) })).not.toContain("<button");
});

test("a seat with a menu says so, and whether it's open, with the menu beside it", () => {
  expect(seat(draw(), "s")).not.toContain("aria-haspopup");
  const closed = seat(draw({ seats: seats.map((s) => ({ ...s, menu: null })) }), "s");
  expect(closed).toContain('aria-haspopup="menu"');
  expect(closed).toContain('aria-expanded="false"');
  const open = seat(draw({ seats: seats.map((s) => (s.id === "s" ? { ...s, menu: <div role="menu">Remind</div> } : s)) }), "s");
  expect(open).toContain('aria-expanded="true"');
  expect(open.indexOf("</button>")).toBeLessThan(open.indexOf('role="menu"')); // not inside the button
});

test("someone left out looks it, and a seat that takes them in and out says which", () => {
  const some = draw({ seats: seats.map((s) => ({ ...s, off: s.id === "m" })) });
  expect(seat(some, "m")).toContain('aria-pressed="false"');
  expect(seat(some, "m")).toContain("opacity-");
  expect(seat(some, "s")).toContain('aria-pressed="true"');
  expect(seat(some, "s")).not.toContain("opacity-");
  expect(draw()).not.toContain("aria-pressed");
});

test("the cat's poses are the app's drawings", () => {
  const layers = { awake: ["peekHead", "dealerBrows", "peekPaws"], asleep: ["asleepBack", "asleepEar", "asleepFront"], box: ["boxBack", "boxHead", "boxFront"], bowl: ["bowl"] } as const;
  for (const pose of ["awake", "asleep", "box", "bowl"] as const) {
    const cat = draw({ cat: pose }).split("data-seat=")[0]!;
    expect(cat).toContain(`data-cat="${pose}"`);
    expect(cat.match(/<path/g)).toHaveLength(layers[pose].reduce((n, layer) => n + art[layer].paths.length, 0));
  }
});

test("the eyes turn to where it looks, a little and never further", () => {
  expect(eyesTowards(null, { x: 100, y: 50 })).toEqual({ x: 0, y: 0 });
  expect(eyesTowards({ x: 900, y: 50 }, { x: 100, y: 50 })).toEqual({ x: 0.15, y: 0 });
  expect(eyesTowards({ x: 100, y: 800 }, { x: 100, y: 50 })).toEqual({ x: 0, y: 0.11 });
  expect(eyesTowards({ x: 100, y: 50 }, { x: 100, y: 50 })).toEqual({ x: 0, y: 0 });
  expect(draw({ lookAt: "s" })).toMatch(/translate\(-?0\.\d+px, ?-?0\.\d+px\)/);
  expect(draw({ lookAt: "s" })).toContain("motion-reduce:transform-none!");
});

test("the middle has what it's given; a figure never breaks, and shrinks as it gets longer", () => {
  const figure = (text: string) => renderToStaticMarkup(<Figure tone="owes">{text}</Figure>);
  expect(draw({ middle: <Figure tone="owes">R 1 120,00</Figure> })).toContain("R 1 120,00");
  expect(figure("R 1 234 567,89")).toContain("whitespace-nowrap");
  expect(figure("R 1 234 567,89")).toContain("text-(--owes)");
  const share = (text: string) => Number(/100cqw \/ ([\d.]+)/.exec(figure(text))![1]);
  expect(share("R 1 234 567,89")).toBeGreaterThan(share("R 120,00"));
});

test("with two currencies in the middle each figure is smaller; a long line is cut, and a title isn't", () => {
  const size = (of: number) => Number(/calc\((\d+)px/.exec(renderToStaticMarkup(<Figure of={of}>R 120,00</Figure>))![1]);
  expect([size(1), size(2), size(3)]).toEqual([42, 30, 22]);
  expect(renderToStaticMarkup(<Line>You owe {LONG}</Line>)).toContain("truncate");
  expect(renderToStaticMarkup(<Title>{LONG}</Title>)).not.toContain("truncate");
});

test("it can't be seen until it knows its size, and takes no space, or a narrow phone could scroll sideways", () => {
  const stage = /<div class="([^"]*\binvisible\b[^"]*)" style="([^"]*)"/.exec(draw())!;
  expect(stage[1]).toContain("overflow-hidden");
  expect(stage[2]).toMatch(/(^|;)width:0(;|$)/);
  expect(stage[2]).toMatch(/(^|;)height:0(;|$)/);
});

describe("a live bill", () => {
  const bill = (version: number, status = "open") => ({ id: "s1", version, status }) as TableSession;
  /** Just enough of a browser for React to run the hook: it draws nothing. */
  function browser() {
    const listeners = new Map<string, Set<() => void>>();
    const events = {
      addEventListener: (type: string, fn: () => void) => void listeners.set(type, (listeners.get(type) ?? new Set()).add(fn)),
      removeEventListener: (type: string, fn: () => void) => void listeners.get(type)?.delete(fn),
    };
    const document = { ...events, nodeType: 9, visibilityState: "visible", activeElement: null, body: null, defaultView: null as unknown };
    const window = { ...events, document, HTMLIFrameElement: class {} };
    document.defaultView = window;
    vi.stubGlobal("window", window);
    vi.stubGlobal("document", document);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = { nodeType: 1, tagName: "DIV", ownerDocument: document, textContent: "", addEventListener: () => {}, removeEventListener: () => {} };
    return { container: container as unknown as Element, document, listeners };
  }
  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  /** Several recovery turns, one at a time: React only draws between waits, so one long wait would hide the reads. */
  const turns = async (n: number) => {
    for (let i = 0; i < n; i++) {
      await wait(RECOVERY_MS);
      await wait(0);
    }
  };

  let server: TableSession | null;
  let page: ReturnType<typeof browser>;
  let seen: ReturnType<typeof useTableSession>;
  let close: () => Promise<void>;

  beforeEach(async () => {
    vi.useFakeTimers();
    page = browser();
    server = bill(1);
    live.hubs.splice(0);
    live.read.mockReset().mockImplementation(async () => server);
    const initial = bill(1);
    function Screen() {
      seen = useTableSession(initial, "http://ledger.test/hubs/table", "g1");
      return null;
    }
    const root = createRoot(page.container);
    close = () => act(async () => root.unmount());
    await act(async () => root.render(<Screen />));
    await wait(0);
    expect(live.read).toHaveBeenCalledOnce(); // the catch-up once it has joined
    live.read.mockClear();
  });
  afterEach(async () => {
    await close();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("an announced change is fetched at once, and only once", async () => {
    server = bill(2);
    await act(async () => live.hubs[0]!.announce({ version: 2, status: "open" }));
    await wait(0);
    expect(seen.session.version).toBe(2);
    expect(live.read).toHaveBeenCalledOnce();
  });

  test("a change whose announcement never arrives shows up anyway, on the same open connection", async () => {
    server = bill(2);
    await act(async () => live.hubs[0]!.announce({ version: 2, status: "open" }));
    await wait(0);
    server = bill(3); // the second claim: nobody is told
    await wait(RECOVERY_MS);
    await wait(0);
    expect(seen.session.version).toBe(3);
    expect(live.hubs).toHaveLength(1);
    expect(live.hubs[0]!.stopped).toBe(false);
  });

  test("an announcement that overtakes a read already on its way isn't lost", async () => {
    let answer!: (s: TableSession) => void;
    live.read.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    await wait(RECOVERY_MS);
    await wait(0);
    server = bill(2);
    await act(async () => live.hubs[0]!.announce({ version: 2, status: "open" }));
    await act(async () => answer(bill(1))); // read before the change
    expect(seen.session.version).toBe(1);
    await wait(1000);
    expect(seen.session.version).toBe(2);
    expect(live.read).toHaveBeenCalledTimes(2);
  });

  /** A read that waits for `answer`, and the signal it was given. */
  function heldRead() {
    const held = {} as { signal: AbortSignal; answer: (s: TableSession) => void };
    live.read.mockImplementationOnce((signal) => new Promise((answer) => Object.assign(held, { signal, answer })));
    return held;
  }

  test("a slow read is never doubled up, and its answer counts", async () => {
    const slow = heldRead();
    await turns(2); // it leaves on the first turn and is still out on the second
    expect(live.read).toHaveBeenCalledOnce();
    await act(async () => slow.answer(bill(2)));
    expect(seen.session.version).toBe(2);
    expect(slow.signal.aborted).toBe(false);
    expect(live.read).toHaveBeenCalledOnce();
  });

  test("a read that hangs is given up, so an announced change still shows; its late answer is ignored", async () => {
    const hung = heldRead();
    await turns(1);
    server = bill(2);
    await act(async () => live.hubs[0]!.announce({ version: 2, status: "open" }));
    await wait(READ_TIMEOUT_MS);
    expect(hung.signal.aborted).toBe(true);
    expect(live.read).toHaveBeenCalledOnce();
    await wait(1000);
    expect(seen.session.version).toBe(2);
    await act(async () => hung.answer(bill(3)));
    expect(seen.session.version).toBe(2);
  });

  test("joining again asks afresh, though an earlier read is still on its way", async () => {
    const before = heldRead();
    await turns(1);
    server = bill(2); // changed while we were away: nobody told us
    await act(async () => live.hubs[0]!.lose());
    await act(async () => live.hubs[0]!.reconnect());
    await wait(0);
    expect(before.signal.aborted).toBe(true);
    expect(seen.session.version).toBe(2);
    await act(async () => before.answer(bill(1)));
    expect(seen.session.version).toBe(2);
    expect(live.read).toHaveBeenCalledTimes(2);
  });

  test("a hidden page asks for nothing, and catches up when it's looked at again", async () => {
    page.document.visibilityState = "hidden";
    server = bill(2);
    await turns(4);
    expect(live.read).not.toHaveBeenCalled();
    page.document.visibilityState = "visible";
    await act(async () => page.listeners.get("visibilitychange")!.forEach((fn) => fn()));
    await wait(0);
    expect(seen.session.version).toBe(2);
  });

  test.each([
    ["access is lost", null],
    ["the bill is confirmed", bill(2, "confirmed")],
    ["the bill is cancelled", bill(2, "cancelled")],
  ])("once %s it stops listening and asking", async (_, now) => {
    server = now;
    await wait(RECOVERY_MS);
    await wait(0);
    expect(now ? seen.session : seen.closed).toEqual(now ?? { how: "unknown", finalKnown: false });
    expect(live.read).toHaveBeenCalledOnce();
    expect(live.hubs[0]!.stopped).toBe(true);
    await turns(4);
    expect(live.read).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  describe("the host confirms only the split they checked", () => {
    type Props = { children?: ReactNode; disabled?: boolean; onClick?: () => void; onChange?: (e: { target: { value: string } }) => void; "aria-label"?: string };
    const LOCK = "Lock and review the split";
    const REVIEW = "Review the split";
    const CONFIRM = "Confirm and split";

    /** Megan's table with Sipho: what each of them pays, in cents. */
    const split = (version: number, status: string, megan: number, sipho: number, over: Partial<TableSession> = {}) =>
      ({
        id: "s1", version, status, title: "Dinner", currency: "ZAR", payerMemberId: "m", payerDisplayName: "Megan", expenseId: null,
        viewer: { kind: "member", id: "m", displayName: "Megan" }, items: [], charges: [], guests: [], scan: null,
        preview: [{ kind: "member", id: "m", displayName: "Megan", amountMinor: megan }, { kind: "member", id: "s", displayName: "Sipho", amountMinor: sipho }],
        ...over,
      }) as unknown as TableSession;

    let screen: ReactNode;
    const elements = (node: ReactNode): ReactElement<Props>[] =>
      Children.toArray(node).flatMap((n) => (isValidElement<Props>(n) ? [n, ...elements(n.props.children)] : []));
    const text = () => words(renderToStaticMarkup(<>{screen}</>));
    const button = (label: string) => elements(screen).find((e) => e.type === "button" && words(renderToStaticMarkup(e)) === label);
    const press = async (label: string) => {
      const found = button(label);
      expect(found, label).toBeDefined();
      expect(found!.props.disabled).toBeFalsy();
      await act(async () => found!.props.onClick!());
      await wait(0);
    };
    /** Something changes elsewhere, and this screen hears of it. */
    const elsewhere = async (now: TableSession) => {
      server = now;
      await act(async () => live.hubs.at(-1)!.announce({ version: now.version, status: now.status }));
      await wait(0);
    };
    const confirmedWith = () => table.confirmTable.mock.calls.map(([, , version]) => version);

    async function host(initial: TableSession) {
      await close();
      server = initial;
      function Screen() {
        screen = HostTable({ initial, groupId: "g1", members: [{ id: "m", displayName: "Megan" }, { id: "s", displayName: "Sipho" }], hubUrl: "http://ledger.test/hubs/table", link: "http://kitty.test/t/s1", qrDataUrl: "data:," });
        return null;
      }
      const root = createRoot(page.container);
      close = () => act(async () => root.unmount());
      await act(async () => root.render(<Screen />));
      await wait(0);
    }

    beforeEach(() => {
      // The ledger's own rules: a repeated move only returns the bill, and a confirm needs it locked at that version.
      table.transition.mockReset().mockImplementation(async (_group, _session, to) => {
        const status = to === "lock" ? "locked" : to === "unlock" ? "open" : "cancelled";
        if (server!.status !== status) server = { ...server!, status, version: server!.version + 1 };
        return { session: server, error: null };
      });
      table.confirmTable.mockReset().mockImplementation(async (_group, _session, expected) => {
        if (server!.status !== "locked") return { session: null, error: "review_required" };
        if (server!.version !== expected) return { session: null, error: "split_changed" };
        server = { ...server!, status: "confirmed", version: expected + 1 };
        return { session: server, error: null };
      });
      table.mapGuest.mockReset();
    });

    test("an open bill offers no way to confirm it, only to lock and check it", async () => {
      await host(split(1, "open", 15400, 11000));
      expect(button(CONFIRM)).toBeUndefined();
      expect(text()).toContain("The split so far");
      expect(button(LOCK)).toBeDefined();
    });

    test("locking shows the split that came back, not the one on the screen, and confirms exactly that", async () => {
      await host(split(1, "open", 15400, 11000));
      server = split(2, "open", 13200, 13200); // the last claim: this screen says Live, but was never told
      expect(text()).toContain("R 154,00");

      await press(LOCK);
      expect(text()).toContain("Check the split");
      expect(text()).toContain("R 132,00");
      expect(text()).not.toMatch(/R 154,00|R 110,00/);
      expect(table.confirmTable).not.toHaveBeenCalled();

      await press(CONFIRM);
      expect(confirmedWith()).toEqual([3]);
      expect(text()).toContain("This bill has been split");
    });

    test("a change after the check takes Confirm away until the new split is checked", async () => {
      await host(split(1, "open", 15400, 11000));
      await press(LOCK);
      await elsewhere(split(5, "locked", 13200, 13200)); // unlocked, claimed and locked again on another device
      expect(button(CONFIRM)).toBeUndefined();
      expect(text()).toContain("The split changed since you checked it.");

      await press(REVIEW);
      expect(text()).toContain("R 132,00");
      await press(CONFIRM);
      expect(confirmedWith()).toEqual([5]);
    });

    test("a bill that was already locked when the page opened is checked first", async () => {
      await host(split(4, "locked", 15400, 11000));
      expect(button(CONFIRM)).toBeUndefined();
      expect(text()).toContain("This bill is locked. Check the split before you confirm it.");
      await press(REVIEW);
      await press(CONFIRM);
      expect(confirmedWith()).toEqual([4]);
    });

    test("a refused confirm is never sent again with new amounts: the host checks those first", async () => {
      await host(split(1, "open", 15400, 11000));
      await press(LOCK);
      server = split(5, "locked", 13200, 13200); // nobody told this screen
      await press(CONFIRM);
      expect(text()).toContain("The split changed. Check the new amounts before you confirm.");
      expect(button(CONFIRM)).toBeUndefined();
      await turns(2);
      expect(confirmedWith()).toEqual([2]);

      await press(REVIEW);
      expect(text()).toContain("R 132,00");
      await press(CONFIRM);
      expect(confirmedWith()).toEqual([2, 5]);
    });

    test("unlocking puts the check away, here or on another device", async () => {
      await host(split(1, "open", 15400, 11000));
      await press(LOCK);
      await press("Unlock");
      expect(button(CONFIRM)).toBeUndefined();
      expect(text()).not.toContain("was unlocked");

      await press(LOCK);
      await elsewhere(split(5, "open", 15400, 11000));
      expect(button(CONFIRM)).toBeUndefined();
      expect(text()).toContain("The bill was unlocked after you checked it.");
      expect(button(LOCK)).toBeDefined();
    });

    test("without an answer the check stands, and trying again sends the same version", async () => {
      await host(split(1, "open", 15400, 11000));
      await press(LOCK);
      table.confirmTable.mockRejectedValueOnce(new Error("offline"));
      await press(CONFIRM);
      expect(text()).toContain("reach Kitty");
      await press(CONFIRM);
      expect(confirmedWith()).toEqual([2, 2]);
    });

    test("a lock that fails shows no split to confirm", async () => {
      await host(split(1, "open", 15400, 11000));
      table.transition.mockRejectedValueOnce(new Error("offline"));
      await press(LOCK);
      expect(button(CONFIRM)).toBeUndefined();
      expect(button(LOCK)).toBeDefined();
    });

    test("matching a guest changes the split, so it's checked again", async () => {
      const claimed = (mappedMemberId: string | null) => ({
        items: [{ id: "i", description: "Salad", quantity: 1, lineTotalMinor: 11000, claimants: [mappedMemberId ? { kind: "member", id: mappedMemberId, displayName: "Sipho" } : { kind: "guest", id: "z", displayName: "Zoe" }] }],
        guests: [{ id: "z", displayName: "Zoe", mappedMemberId }],
      }) as unknown as Partial<TableSession>;
      await host(split(1, "open", 15400, 11000, claimed(null)));
      await press(LOCK);
      expect(button(CONFIRM)!.props.disabled).toBe(true);

      table.mapGuest.mockImplementation(async () => {
        server = split(3, "locked", 15400, 11000, claimed("s"));
        return { session: server, error: null, member: null };
      });
      const who = elements(screen).find((e) => e.type === "select" && e.props["aria-label"] === "Who is Zoe?")!;
      await act(async () => who.props.onChange!({ target: { value: "s" } }));
      await wait(0);
      expect(button(CONFIRM)).toBeUndefined();
      await press(REVIEW);
      await press(CONFIRM);
      expect(confirmedWith()).toEqual([3]);
    });
  });

  test("closing the page leaves nothing running", async () => {
    await close();
    expect(live.hubs[0]!.stopped).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(page.listeners.get("visibilitychange")!.size).toBe(0);
    expect(page.listeners.get("online")!.size).toBe(0);
    await turns(4);
    expect(live.read).not.toHaveBeenCalled();
  });
});
