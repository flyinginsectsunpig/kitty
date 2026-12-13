import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import { router } from "expo-router";
import { AccessibilityInfo } from "react-native";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import Activity from "../src/app/(app)/groups/[id]/activity";
import Roulette from "../src/app/(app)/groups/[id]/roulette";
import { fakeLedger, json } from "./support/fake-ledger";
import { G, group, groupRoutes, ME, SAM } from "./support/group";
import { renderApp } from "./support/render-app";

const routes = { "(app)/groups/[id]/_layout": GroupLayout, "(app)/groups/[id]/roulette": Roulette, "(app)/groups/[id]/activity": Activity };

const entries = (sam: number, me: number) => [
  { memberId: SAM, displayName: "Sam", tickets: sam, chance: sam / (sam + me) },
  { memberId: ME, displayName: "Zee", tickets: me, chance: me / (sam + me) },
];
const preview = (mode: string, sam = 1, me = 1) => json(200, { mode, entries: entries(sam, me) });
const spun = (mode: string) =>
  json(201, {
    id: "s1", mode, entries: entries(10, 1), winnerMemberId: SAM, winnerDisplayName: "Sam",
    spunByMemberId: ME, spunByDisplayName: "Zee", createdAt: "2026-11-30T18:00:00Z",
  });

beforeEach(() => jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true));
afterEach(() => jest.restoreAllMocks());

const weightedPreview = (req: Request) => (new URL(req.url).searchParams.get("mode") === "weighted" ? preview("weighted", 10, 1) : preview("equal"));

test("shows the server's chances", async () => {
  const { client, calls } = fakeLedger(groupRoutes({ [`GET /groups/${G}/spins/preview`]: weightedPreview }));
  await renderApp(routes, client, `/groups/${G}/roulette`);
  await fireEvent.press(await screen.findByRole("radio", { name: "By what's owed" }));
  expect(await screen.findByRole("checkbox", { name: "Sam, 91 percent, in the draw" })).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: "You, 9 percent, in the draw" })).toBeTruthy();
  const last = calls.filter((c) => c.path.endsWith("/spins/preview")).at(-1)!;
  expect(new URLSearchParams(last.search).getAll("memberIds").sort()).toEqual([ME, SAM].sort());
});

test("spinning sends the shown tickets and shows the winner", async () => {
  const { client, calls } = fakeLedger(
    groupRoutes({ [`GET /groups/${G}/spins/preview`]: weightedPreview, [`POST /groups/${G}/spins`]: () => spun("weighted") }),
  );
  await renderApp(routes, client, `/groups/${G}/roulette`);
  await fireEvent.press(await screen.findByRole("radio", { name: "By what's owed" }));
  await screen.findByRole("checkbox", { name: "Sam, 91 percent, in the draw" });
  await fireEvent.press(screen.getByRole("button", { name: "Draw a name" }));

  expect(await screen.findByText("Sam pays.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Add the bill, paid by Sam" })).toBeTruthy();
  const post = calls.find((c) => c.method === "POST")!;
  expect(post.body).toEqual({
    id: expect.stringMatching(/^[0-9a-f-]{36}$/),
    mode: "weighted",
    memberIds: [SAM, ME],
    expectedTickets: [{ memberId: SAM, tickets: 10 }, { memberId: ME, tickets: 1 }],
  });
  expect(post.headers.get("Idempotency-Key")).toBe(post.body.id);
});

test("changed chances are shown again with the message", async () => {
  let posts = 0;
  const { client, calls } = fakeLedger(
    groupRoutes({
      [`GET /groups/${G}/spins/preview`]: () => preview("equal"),
      [`POST /groups/${G}/spins`]: () => (++posts === 1 ? json(409, { code: "chances_changed" }) : spun("equal")),
    }),
  );
  await renderApp(routes, client, `/groups/${G}/roulette`);
  await screen.findByRole("checkbox", { name: "Sam, 50 percent, in the draw" });
  const before = calls.filter((c) => c.path.endsWith("/spins/preview")).length;
  await fireEvent.press(screen.getByRole("button", { name: "Draw a name" }));

  expect(await screen.findByText("The chances changed. Check them and spin again.")).toBeTruthy();
  await waitFor(() => expect(calls.filter((c) => c.path.endsWith("/spins/preview")).length).toBe(before + 1));
  expect(screen.queryByText("Sam pays.")).toBeNull();
});

test("fewer than two people, and the button is off", async () => {
  const { client } = fakeLedger(groupRoutes({ [`GET /groups/${G}/spins/preview`]: () => preview("equal") }));
  await renderApp(routes, client, `/groups/${G}/roulette`);
  await screen.findByRole("checkbox", { name: "Sam, 50 percent, in the draw" });
  await fireEvent.press(screen.getByRole("checkbox", { name: /^Sam/ }));
  expect(await screen.findByText("Pick at least two people.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Draw a name" }).props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
});

test("someone who left the group shows the ledger's reason, and the people and chances reload", async () => {
  const { client, calls } = fakeLedger(
    groupRoutes({
      [`GET /groups/${G}/spins/preview`]: () => preview("equal"),
      [`POST /groups/${G}/spins`]: () => json(400, { code: "member_not_in_group" }),
    }),
  );
  await renderApp(routes, client, `/groups/${G}/roulette`);
  await screen.findByRole("checkbox", { name: "Sam, 50 percent, in the draw" });
  const count = (path: string) => calls.filter((c) => c.method === "GET" && c.path === path).length;
  const groupLoads = count(`/groups/${G}`);
  const previews = count(`/groups/${G}/spins/preview`);
  await fireEvent.press(screen.getByRole("button", { name: "Draw a name" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  await waitFor(() => expect(count(`/groups/${G}`)).toBe(groupLoads + 1));
  await waitFor(() => expect(count(`/groups/${G}/spins/preview`)).toBe(previews + 1));
});

const LEE = "55555555-5555-4555-8555-555555555555";
const three = { ...group, members: [...group.members, { id: LEE, displayName: "Lee", userId: null, isPlaceholder: true, paymentDetails: null }] };
const previewOf = (ids: string[]) =>
  json(200, { mode: "equal", entries: ids.map((id) => ({ memberId: id, displayName: id === LEE ? "Lee" : id === SAM ? "Sam" : "Zee", tickets: 1, chance: 1 / ids.length })) });

test("a slow answer for an older choice of people never replaces the newer one", async () => {
  let releaseOld: (() => void) | undefined;
  const { client, calls } = fakeLedger(
    groupRoutes({
      [`GET /groups/${G}`]: () => json(200, three),
      [`GET /groups/${G}/spins/preview`]: async (req) => {
        const ids = new URL(req.url).searchParams.getAll("memberIds");
        if (ids.length === 2) await new Promise<void>((r) => (releaseOld = r)); // the answer without Lee arrives last
        return previewOf(ids);
      },
      [`POST /groups/${G}/spins`]: () => spun("equal"),
    }),
  );
  await renderApp(routes, client, `/groups/${G}/roulette`);
  await screen.findByRole("checkbox", { name: "Lee, 33 percent, in the draw" });
  await fireEvent.press(screen.getByRole("checkbox", { name: /^Lee/ })); // out: asks for Zee and Sam (slow)
  expect(screen.getByRole("button", { name: "Draw a name" }).props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
  await fireEvent.press(screen.getByRole("checkbox", { name: /^Lee/ })); // back in: asks for all three
  expect(await screen.findByRole("checkbox", { name: "Lee, 33 percent, in the draw" })).toBeTruthy();
  await waitFor(() => expect(releaseOld).toBeDefined());
  releaseOld!();
  await waitFor(() => expect(calls.filter((c) => c.path.endsWith("/spins/preview")).length).toBe(3));
  // Let the slow answer land (Node's own timer: the router's test harness may fake the global one).
  await act(() => new Promise<void>((r) => require("timers").setTimeout(r, 200)));
  expect(screen.getByRole("checkbox", { name: "Lee, 33 percent, in the draw" })).toBeTruthy(); // the stale answer was ignored
  await fireEvent.press(screen.getByRole("button", { name: "Draw a name" }));
  await screen.findByText("Sam pays.");
  expect(calls.find((c) => c.method === "POST")!.body.memberIds).toHaveLength(3);
});

test("the people and the mode can't change while a spin is on its way", async () => {
  let answer: ((r: Response) => void) | undefined;
  const { client } = fakeLedger(
    groupRoutes({
      [`GET /groups/${G}/spins/preview`]: () => preview("equal"),
      [`POST /groups/${G}/spins`]: () => new Promise<Response>((r) => (answer = r)),
    }),
  );
  await renderApp(routes, client, `/groups/${G}/roulette`);
  await screen.findByRole("checkbox", { name: "Sam, 50 percent, in the draw" });
  await fireEvent.press(screen.getByRole("button", { name: "Draw a name" }));
  await waitFor(() => expect(answer).toBeDefined());
  expect(screen.getByRole("radio", { name: "By what's owed" }).props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
  expect(screen.getByRole("checkbox", { name: /^Sam/ }).props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
  answer!(spun("equal"));
  expect(await screen.findByText("Sam pays.")).toBeTruthy();
});

test("a retry after a gateway timeout and request_in_progress replays the same spin", async () => {
  const answers = [() => json(504, {}), () => json(409, { code: "request_in_progress" }), () => spun("equal")];
  const { client, calls } = fakeLedger(
    groupRoutes({
      [`GET /groups/${G}/spins/preview`]: () => preview("equal"),
      [`POST /groups/${G}/spins`]: () => answers.shift()!(),
    }),
  );
  await renderApp(routes, client, `/groups/${G}/roulette`);
  await screen.findByRole("checkbox", { name: "Sam, 50 percent, in the draw" });
  for (let i = 0; i < 3; i++) {
    await waitFor(() => expect(screen.getByRole("button", { name: "Draw a name" }).props.accessibilityState).toEqual(expect.objectContaining({ disabled: false })));
    await fireEvent.press(screen.getByRole("button", { name: "Draw a name" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST")).toHaveLength(i + 1));
  }
  expect(await screen.findByText("Sam pays.")).toBeTruthy();
  const keys = calls.filter((c) => c.method === "POST").map((c) => c.headers.get("Idempotency-Key"));
  expect(new Set(keys).size).toBe(1);
});

describe("the draw", () => {
  const slow = { timeout: 5000 };
  const announce = () => jest.mocked(AccessibilityInfo.announceForAccessibility);
  const scene = () => screen.queryByTestId("draw", { includeHiddenElements: true });
  const caught = () => screen.queryByTestId("caught", { includeHiddenElements: true });
  const drawIt = () => fireEvent.press(screen.getByRole("button", { name: "Draw a name" }));
  beforeEach(() => {
    jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockClear().mockImplementation(() => {});
    jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(false);
  });
  async function open(spin: () => Response | Promise<Response> = () => spun("equal")) {
    const { client, calls } = fakeLedger(groupRoutes({ [`GET /groups/${G}/spins/preview`]: () => preview("equal"), [`POST /groups/${G}/spins`]: spin }));
    const { app } = await renderApp(routes, client, `/groups/${G}/roulette`);
    await screen.findByRole("checkbox", { name: "Sam, 50 percent, in the draw" });
    return { app, count: (method: string, end: string) => calls.filter((c) => c.method === method && c.path.endsWith(end)).length };
  }

  test("nothing is thrown before the ledger answers", async () => {
    let answer!: (r: Response) => void;
    await open(() => new Promise<Response>((r) => (answer = r)));
    await drawIt();
    await waitFor(() => expect(answer).toBeDefined());
    expect(scene()).toBeNull();
    expect(screen.getByRole("button", { name: "Draw a name" }).props.accessibilityState).toMatchObject({ busy: true });
    await act(async () => answer(spun("equal")));
    await waitFor(() => expect(scene()).toBeTruthy());
  });

  test("the cat brings up the winner the ledger picked", async () => {
    await open();
    await drawIt();
    await waitFor(() => expect(scene()).toBeTruthy());
    expect(screen.queryByText("Sam pays.")).toBeNull();
    expect(caught()).toHaveTextContent("Sam");
    expect(await screen.findByText("Sam pays.", {}, slow)).toBeTruthy();
    expect(screen.getByText("Everyone in the group can see this.")).toBeTruthy();
    expect(scene()).toBeNull();
    expect(caught()).toHaveTextContent("Sam");
    expect(announce().mock.calls).toEqual([["Sam pays."]]);
  }, 10000);

  test("a tap skips to the end", async () => {
    await open();
    await drawIt();
    await waitFor(() => expect(scene()).toBeTruthy());
    await fireEvent.press(scene()!);
    expect(screen.getByText("Sam pays.")).toBeTruthy();
    expect(announce().mock.calls).toEqual([["Sam pays."]]);
  });

  test("with animations removed the result shows straight away", async () => {
    jest.mocked(AccessibilityInfo.isReduceMotionEnabled).mockResolvedValue(true);
    await open();
    await drawIt();
    expect(await screen.findByText("Sam pays.")).toBeTruthy();
    expect(scene()).toBeNull();
    expect(announce().mock.calls).toEqual([["Sam pays."]]);
  });

  test("a fish is a checkbox that says the chance", async () => {
    await open();
    const sam = screen.getByRole("checkbox", { name: "Sam, 50 percent, in the draw" });
    expect(sam.props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.getAllByText("50%")).toHaveLength(2);
    await fireEvent.press(sam);
    expect(screen.getByRole("checkbox", { name: "Sam, not in the draw" }).props.accessibilityState).toMatchObject({ checked: false });
    expect(screen.queryByText("50%")).toBeNull();
  });

  test("Go again puts the fish back and fetches fresh chances, and doesn't draw", async () => {
    const { count } = await open();
    await drawIt();
    await waitFor(() => expect(scene()).toBeTruthy());
    await fireEvent.press(scene()!);
    const previews = count("GET", "/spins/preview");
    await fireEvent.press(screen.getByRole("button", { name: "Go again" }));
    expect(await screen.findByRole("checkbox", { name: "Sam, 50 percent, in the draw" })).toBeTruthy();
    expect(screen.queryByText("Sam pays.")).toBeNull();
    expect(caught()).toBeNull();
    expect(count("GET", "/spins/preview")).toBe(previews + 1);
    expect(count("POST", "/spins")).toBe(1);
  });

  test("leaving in the middle announces nothing", async () => {
    await open();
    await drawIt();
    await waitFor(() => expect(scene()).toBeTruthy());
    await act(async () => router.replace(`/groups/${G}/activity`));
    expect(scene()).toBeNull();
    await act(() => new Promise<void>((r) => require("timers").setTimeout(r, 3500)));
    expect(announce()).not.toHaveBeenCalled();
  }, 10000);
});

test("a spin in the activity names who pays, who spun, and the chances", async () => {
  const spin = {
    id: "s1", mode: "weighted", entries: entries(10, 1), winnerMemberId: SAM, winnerDisplayName: "Sam",
    spunByMemberId: ME, spunByDisplayName: "Zee", createdAt: "2026-11-30T18:00:00Z",
  };
  const feed = [{ id: "a1", at: "2026-11-30T18:00:00Z", actorDisplayName: "Zee", actorUserId: "user-me", entityType: "spin", entityId: "s1", action: "created", before: null, after: spin }];
  const { client } = fakeLedger(groupRoutes({ [`GET /groups/${G}/activity`]: () => json(200, feed) }));
  await renderApp(routes, client, `/groups/${G}/activity`);
  expect(await screen.findByText("Who pays? Sam pays. Spun by Zee")).toBeTruthy();
  expect(screen.getByText("Sam 10 tickets (91%) · Zee 1 ticket (9%)")).toBeTruthy();
});
