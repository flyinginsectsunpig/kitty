import { fireEvent, screen, waitFor } from "expo-router/testing-library";
import { AccessibilityInfo } from "react-native";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import Activity from "../src/app/(app)/groups/[id]/activity";
import Roulette from "../src/app/(app)/groups/[id]/roulette";
import { fakeLedger, json } from "./support/fake-ledger";
import { G, groupRoutes, ME, SAM } from "./support/group";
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
  await fireEvent.press(await screen.findByRole("radio", { name: "Weighted" }));
  expect(await screen.findByText("Sam 10 tickets (91%)")).toBeTruthy();
  expect(screen.getByText("You 1 ticket (9%)")).toBeTruthy();
  const last = calls.filter((c) => c.path.endsWith("/spins/preview")).at(-1)!;
  expect(new URLSearchParams(last.search).getAll("memberIds").sort()).toEqual([ME, SAM].sort());
});

test("spinning sends the shown tickets and shows the winner", async () => {
  const { client, calls } = fakeLedger(
    groupRoutes({ [`GET /groups/${G}/spins/preview`]: weightedPreview, [`POST /groups/${G}/spins`]: () => spun("weighted") }),
  );
  await renderApp(routes, client, `/groups/${G}/roulette`);
  await fireEvent.press(await screen.findByRole("radio", { name: "Weighted" }));
  await screen.findByText("Sam 10 tickets (91%)");
  await fireEvent.press(screen.getByRole("button", { name: "Spin" }));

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
  await screen.findByText("Sam 1 ticket (50%)");
  const before = calls.filter((c) => c.path.endsWith("/spins/preview")).length;
  await fireEvent.press(screen.getByRole("button", { name: "Spin" }));

  expect(await screen.findByText("The chances changed. Check them and spin again.")).toBeTruthy();
  await waitFor(() => expect(calls.filter((c) => c.path.endsWith("/spins/preview")).length).toBe(before + 1));
  expect(screen.queryByText("Sam pays.")).toBeNull();
});

test("unticking leaves fewer than two and disables Spin", async () => {
  const { client } = fakeLedger(groupRoutes({ [`GET /groups/${G}/spins/preview`]: () => preview("equal") }));
  await renderApp(routes, client, `/groups/${G}/roulette`);
  await screen.findByText("Sam 1 ticket (50%)");
  await fireEvent.press(screen.getByRole("checkbox", { name: "Sam" }));
  expect(await screen.findByText("Pick at least two people.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Spin" }).props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
});

test("someone who left the group shows the ledger's reason", async () => {
  const { client } = fakeLedger(
    groupRoutes({
      [`GET /groups/${G}/spins/preview`]: () => preview("equal"),
      [`POST /groups/${G}/spins`]: () => json(400, { code: "member_not_in_group" }),
    }),
  );
  await renderApp(routes, client, `/groups/${G}/roulette`);
  await screen.findByText("Sam 1 ticket (50%)");
  await fireEvent.press(screen.getByRole("button", { name: "Spin" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
});

test("a spin in the activity names who pays, who spun, and the chances", async () => {
  const spin = {
    id: "s1", mode: "weighted", entries: entries(10, 1), winnerMemberId: SAM, winnerDisplayName: "Sam",
    spunByMemberId: ME, spunByDisplayName: "Zee", createdAt: "2026-11-30T18:00:00Z",
  };
  const feed = [{ id: "a1", at: "2026-11-30T18:00:00Z", actorDisplayName: "Zee", entityType: "spin", entityId: "s1", action: "created", before: null, after: spin }];
  const { client } = fakeLedger(groupRoutes({ [`GET /groups/${G}/activity`]: () => json(200, feed) }));
  await renderApp(routes, client, `/groups/${G}/activity`);
  expect(await screen.findByText("Roulette (weighted): Sam pays. Spun by Zee")).toBeTruthy();
  expect(screen.getByText("Sam 10 tickets (91%) · Zee 1 ticket (9%)")).toBeTruthy();
});
