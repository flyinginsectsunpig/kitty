import { fireEvent, screen, waitFor } from "expo-router/testing-library";
import { planLabels, planTabs } from "@kitty/core";
import Planning from "../src/app/(app)/groups/[id]/planning";
import { GroupProvider, groupContext } from "../src/group/GroupContext";
import { fakeLedger, json, type Handler } from "./support/fake-ledger";
import { G, ME, SAM, group, groupRoutes } from "./support/group";
import { renderApp } from "./support/render-app";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PLANNING = `GET /groups/${G}/planning`;
const SWITCH = `PATCH /groups/${G}`;
const INVITES = "Open invites to this group expire. Send new ones after switching.";
const CREATOR = "Only the person who created the group can make it a household.";
const COORDINATOR = "Only the coordinator can switch a household back to Casual, and only once every pot is empty.";

/** A plan as the ledger reads it: Zee, signed in, looking at a casual group unless told otherwise. */
const plan = (extra: Record<string, unknown> = {}) => ({
  version: 1, month: "2026-12", currency: "ZAR", items: [], activity: [], reminders: false, missingRates: 0, removedIds: [] as string[],
  meId: ME, coordinatorId: null as string | null, household: false, ...extra,
});
const label = (action: string) => planLabels[action] ?? action;

/** Opens the group's plans page with the group as its screens get it: its plan settings are on it, with no tabs to pick. */
async function openSettings(routes: Record<string, Handler>) {
  const reload = jest.fn(async () => {});
  const { client, calls } = fakeLedger(groupRoutes({ "GET /me/plans": () => json(200, []), ...routes }));
  const Screen = () => (
    <GroupProvider value={groupContext(group, "user-me", reload)!}>
      <Planning />
    </GroupProvider>
  );
  await renderApp({ "(app)/groups/[id]/planning": Screen }, client, `/groups/${G}/planning`);
  await screen.findByTestId("plan-settings");
  // The planning board's tabs and its own history are gone: history is Activity's, plans open on Plans.
  for (const tab of Object.values(planTabs)) expect(screen.queryByText(tab)).toBeNull();
  return { calls, reload, patches: () => calls.filter((c) => c.method === "PATCH"), posts: () => calls.filter((c) => c.method === "POST") };
}

const readAfterSwitch = (calls: { method: string; path: string }[]) => {
  const order = calls.map((c) => `${c.method} ${c.path}`);
  return order.indexOf(SWITCH) >= 0 && order.lastIndexOf(PLANNING) > order.indexOf(SWITCH);
};

test("a casual group's settings say its type, and nothing is sent until the switch is confirmed", async () => {
  const { patches } = await openSettings({ [PLANNING]: () => json(200, plan()) });
  expect(screen.getByText("Group type · Casual")).toBeTruthy();
  expect(screen.queryByText(label("household"))).toBeNull(); // the old hidden action is gone
  await fireEvent.press(screen.getByText("Switch to Household"));
  expect(screen.getByText("Switch to Household?")).toBeTruthy();
  for (const line of [INVITES, CREATOR, COORDINATOR]) expect(screen.getByText(line)).toBeTruthy();
  expect(patches()).toHaveLength(0);
  await fireEvent.press(screen.getByText("Keep Casual"));
  expect(screen.queryByText("Switch to Household?")).toBeNull();
  expect(screen.getByText("Group type · Casual")).toBeTruthy();
  expect(patches()).toHaveLength(0);
});

test("each confirmed switch is sent once with its own key, then the plan and group are read as the ledger now has them", async () => {
  let current = plan();
  const { calls, patches, reload } = await openSettings({
    [PLANNING]: () => json(200, current),
    [SWITCH]: async (req) => {
      const { kind } = await req.json();
      current = kind === "household" ? plan({ version: 2, household: true, coordinatorId: ME }) : plan({ version: 3 });
      return json(200, { ...group, kind, coordinatorMemberId: kind === "household" ? ME : null });
    },
  });
  await fireEvent.press(screen.getByText("Switch to Household"));
  await fireEvent.press(screen.getByRole("button", { name: "Yes, switch to Household" }));
  expect(await screen.findByText("This group is now Household.")).toBeTruthy();
  expect(screen.getByText("Group type · Household")).toBeTruthy();
  expect(screen.getByText("Coordinator · Zee")).toBeTruthy();
  expect(patches()).toHaveLength(1);
  expect(patches()[0]!.path).toBe(`/groups/${G}`);
  expect(patches()[0]!.body).toEqual({ kind: "household" });
  expect(patches()[0]!.headers.get("Idempotency-Key")).toMatch(UUID);
  expect(readAfterSwitch(calls)).toBe(true);
  expect(reload).toHaveBeenCalledTimes(1);

  // Zee coordinates now, so the way back is offered.
  await fireEvent.press(screen.getByText("Switch to Casual"));
  await fireEvent.press(screen.getByRole("button", { name: "Yes, switch to Casual" }));
  expect(await screen.findByText("This group is now Casual.")).toBeTruthy();
  expect(screen.getByText("Group type · Casual")).toBeTruthy();
  expect(patches().map((c) => c.body)).toEqual([{ kind: "household" }, { kind: "casual" }]);
  expect(patches()[1]!.headers.get("Idempotency-Key")).toMatch(UUID);
  expect(patches()[1]!.headers.get("Idempotency-Key")).not.toBe(patches()[0]!.headers.get("Idempotency-Key"));
  expect(reload).toHaveBeenCalledTimes(2);
});

test("pressing Yes again while the switch is on its way sends it once", async () => {
  let answer: (response: Response) => void = () => {};
  const { patches } = await openSettings({
    [PLANNING]: () => json(200, plan()),
    [SWITCH]: () => new Promise<Response>((resolve) => { answer = resolve; }),
  });
  await fireEvent.press(screen.getByText("Switch to Household"));
  const yes = screen.getByRole("button", { name: "Yes, switch to Household" });
  await fireEvent.press(yes);
  await waitFor(() => expect(patches()).toHaveLength(1));
  await fireEvent.press(yes);
  expect(patches()).toHaveLength(1);
  answer(json(403, { code: "forbidden" }));
  expect(await screen.findByText("Only the person who created this group can make it a household.")).toBeTruthy();
  expect(patches()).toHaveLength(1);
});

test.each([
  [403, "Only the person who created this group can make it a household."],
  [404, "This group is no longer available to you."],
  [409, "This group changed. Refresh and check its type before trying again."],
])("when the ledger answers %i, the switch says why, claims no success, and the board is read again", async (status, said) => {
  const { calls, reload } = await openSettings({
    [PLANNING]: () => json(200, plan()),
    [SWITCH]: () => json(status, { code: "refused", detail: "Sam still holds R 500,00 in House pot" }),
  });
  await fireEvent.press(screen.getByText("Switch to Household"));
  await fireEvent.press(screen.getByRole("button", { name: "Yes, switch to Household" }));
  expect(await screen.findByText(said)).toBeTruthy();
  expect(screen.queryByText("This group is now Household.")).toBeNull();
  expect(screen.queryByText(/Sam still holds|500/)).toBeNull();
  expect(screen.getByText("Group type · Casual")).toBeTruthy();
  expect(readAfterSwitch(calls)).toBe(true);
  expect(reload).toHaveBeenCalled();
});

test("a dropped connection says so, and the board is read again rather than assumed switched", async () => {
  const { patches } = await openSettings({
    [PLANNING]: () => json(200, plan()),
    [SWITCH]: () => {
      throw new TypeError("Network request failed");
    },
  });
  await fireEvent.press(screen.getByText("Switch to Household"));
  await fireEvent.press(screen.getByRole("button", { name: "Yes, switch to Household" }));
  expect(await screen.findByText("Couldn't reach Kitty. Check your connection, then refresh to see whether the group switched.")).toBeTruthy();
  expect(screen.queryByText("This group is now Household.")).toBeNull();
  expect(screen.getByText("Group type · Casual")).toBeTruthy();
  expect(patches()).toHaveLength(1);
});

test("the coordinator is offered the way back, and a refusal while pots hold money says what to do without the ledger's detail", async () => {
  const { patches, reload } = await openSettings({
    [PLANNING]: () => json(200, plan({ household: true, coordinatorId: ME })),
    [SWITCH]: () => json(409, { code: "pots_not_empty", detail: "Sam still holds R 500,00 in House pot" }),
  });
  expect(screen.getByText("Group type · Household")).toBeTruthy();
  for (const action of ["reminders", "transfer", "remove"]) expect(screen.getByText(label(action))).toBeTruthy();
  await fireEvent.press(screen.getByText("Switch to Casual"));
  expect(screen.getByText("Switch to Casual?")).toBeTruthy();
  expect(screen.getByText(COORDINATOR)).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "Yes, switch to Casual" }));
  expect(await screen.findByText("Empty every pot first, then switch back to Casual. Refresh to check what's still held.")).toBeTruthy();
  expect(screen.queryByText(/Sam still holds|500/)).toBeNull();
  expect(screen.queryByText("This group is now Casual.")).toBeNull();
  expect(screen.getByText("Group type · Household")).toBeTruthy();
  expect(patches().map((c) => c.body)).toEqual([{ kind: "casual" }]);
  expect(reload).toHaveBeenCalled();
});

/** POST /planning as the ledger keeps it: a stale version is 409, a key seen before replays its answer, a write bumps the version. */
function planningLedger(start: ReturnType<typeof plan>, apply: (body: any, now: ReturnType<typeof plan>) => ReturnType<typeof plan>) {
  const state = { current: start, seen: new Map<string, Response>(), drop: false };
  const routes: Record<string, Handler> = {
    [PLANNING]: () => json(200, state.current),
    [`POST /groups/${G}/planning`]: async (req) => {
      const body = await req.json();
      const key = req.headers.get("Idempotency-Key")!;
      const seen = state.seen.get(key);
      if (seen) return seen.clone();
      const answer = body.version !== state.current.version ? json(409, { code: "plan_changed" })
        : json(200, (state.current = { ...apply(body, state.current), version: state.current.version + 1 }));
      state.seen.set(key, answer.clone());
      if (state.drop) {
        state.drop = false;
        throw new TypeError("Network request failed"); // it landed, and the answer was lost
      }
      return answer;
    },
  };
  return { state, routes };
}

test("reminders: confirmed first, then one planning command keyed by its operation ID, and the ledger's answer shown", async () => {
  const { state, routes } = planningLedger(plan(), (_, now) => ({ ...now, reminders: !now.reminders }));
  const { posts } = await openSettings(routes);
  expect(screen.getByText("Reminders off")).toBeTruthy();
  await fireEvent.press(screen.getByText(label("reminders")));
  await fireEvent.press(screen.getByRole("button", { name: "Review before saving" }));
  expect(screen.getByRole("button", { name: "Confirm: Turn reminders on" })).toBeTruthy();
  expect(posts()).toHaveLength(0);
  await fireEvent.press(screen.getByRole("button", { name: "Confirm: Turn reminders on" }));
  expect(await screen.findByText("Saved to the group.")).toBeTruthy();
  expect(screen.getByText("Reminders on")).toBeTruthy();
  expect(posts()).toHaveLength(1);
  expect(posts()[0]!.body).toMatchObject({ action: "reminders", version: 1, month: "2026-12", amountMinor: 0 });
  expect(posts()[0]!.headers.get("Idempotency-Key")).toBe(posts()[0]!.body.id);
  expect(state.current.version).toBe(2);
});

test("handing over coordinating: only the coordinator, never to themselves, confirmed first; the group is read again after", async () => {
  const { routes } = planningLedger(plan({ household: true, coordinatorId: ME }), (body, now) => ({ ...now, coordinatorId: body.memberId }));
  const { posts, reload } = await openSettings(routes);
  await fireEvent.press(screen.getByText(label("transfer")));
  expect(screen.queryByRole("radio", { name: "Zee" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Review before saving" }));
  expect(screen.getByText("Choose a member.")).toBeTruthy(); // nobody chosen: nothing to confirm
  await fireEvent.press(screen.getByRole("radio", { name: "Sam" }));
  await fireEvent.press(screen.getByRole("button", { name: "Review before saving" }));
  await fireEvent.press(screen.getByRole("button", { name: "Confirm: Hand over coordinating to Sam" }));
  expect(await screen.findByText("Coordinator · Sam")).toBeTruthy();
  expect(screen.queryByText(label("transfer"))).toBeNull(); // Sam coordinates now
  expect(posts().map((p) => p.body)).toEqual([expect.objectContaining({ action: "transfer", memberId: SAM, version: 1 })]);
  expect(reload).toHaveBeenCalledTimes(1);
});

test("removing someone: an answer that never came stays frozen and only goes again as it was; never saved twice", async () => {
  const { state, routes } = planningLedger(plan({ household: true, coordinatorId: ME }), (_, now) => ({ ...now, removedIds: [SAM] }));
  const { posts } = await openSettings(routes);
  await fireEvent.press(screen.getByText(label("remove")));
  await fireEvent.press(screen.getByRole("radio", { name: "Sam" }));
  await fireEvent.press(screen.getByRole("button", { name: "Review before saving" }));
  state.drop = true;
  await fireEvent.press(screen.getByRole("button", { name: "Confirm: Remove Sam from Flat 4B" }));
  expect(await screen.findByText(/^Kitty didn't confirm it\./)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Close" })).toBeTruthy(); // it can be put aside, not changed: nothing else starts while it waits
  expect(screen.queryByRole("button", { name: "Confirm: Remove Sam from Flat 4B" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Send the same again" }));
  expect(await screen.findByText("Saved to the group.")).toBeTruthy();
  expect(posts()).toHaveLength(2);
  expect(posts()[1]!.body).toEqual(posts()[0]!.body);
  expect(posts()[1]!.headers.get("Idempotency-Key")).toBe(posts()[0]!.headers.get("Idempotency-Key"));
  expect(state.current.version).toBe(2); // applied once
});

test("a change made elsewhere meanwhile: refused as stale, nothing claimed saved, the settings read again", async () => {
  const { state, routes } = planningLedger(plan(), (_, now) => ({ ...now, reminders: !now.reminders }));
  const { calls } = await openSettings(routes);
  await fireEvent.press(screen.getByText(label("reminders")));
  await fireEvent.press(screen.getByRole("button", { name: "Review before saving" }));
  state.current = plan({ version: 5, reminders: true });
  const reads = calls.filter((c) => `${c.method} ${c.path}` === PLANNING).length;
  await fireEvent.press(screen.getByRole("button", { name: "Confirm: Turn reminders on" }));
  expect(await screen.findByText("The plan changed. Check it and confirm again.")).toBeTruthy();
  expect(screen.queryByText("Saved to the group.")).toBeNull();
  await waitFor(() => expect(calls.filter((c) => `${c.method} ${c.path}` === PLANNING).length).toBe(reads + 1));
  expect(state.current.version).toBe(5);
});

test("in a household coordinated by someone else, the type shows but the way back isn't offered", async () => {
  const { patches } = await openSettings({ [PLANNING]: () => json(200, plan({ household: true, coordinatorId: SAM })) });
  expect(screen.getByText("Group type · Household")).toBeTruthy();
  expect(screen.getByText("Coordinator · Sam")).toBeTruthy();
  expect(screen.getByText(label("reminders"))).toBeTruthy();
  expect(screen.queryByText("Switch to Casual")).toBeNull();
  expect(screen.queryByText(label("transfer"))).toBeNull();
  expect(patches()).toHaveLength(0);
});
