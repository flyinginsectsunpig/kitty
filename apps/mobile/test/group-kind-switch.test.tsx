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
  version: 1, month: "2026-12", currency: "ZAR", items: [], activity: [], reminders: false, missingRates: 0,
  meId: ME, coordinatorId: null, household: false, ...extra,
});
const label = (action: string) => planLabels[action] ?? action;

/** Opens the planning route with the group as its screens get it, and goes to Settings. */
async function openSettings(routes: Record<string, Handler>) {
  const reload = jest.fn(async () => {});
  const { client, calls } = fakeLedger(groupRoutes({ [`GET /groups/${G}/expenses`]: () => json(200, { items: [] }), ...routes }));
  const Screen = () => (
    <GroupProvider value={groupContext(group, "user-me", reload)!}>
      <Planning />
    </GroupProvider>
  );
  await renderApp({ "(app)/groups/[id]/planning": Screen }, client, `/groups/${G}/planning`);
  await fireEvent.press(await screen.findByText(planTabs.settings));
  return { calls, reload, patches: () => calls.filter((c) => c.method === "PATCH") };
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

test("in a household coordinated by someone else, the type shows but the way back isn't offered", async () => {
  const { patches } = await openSettings({ [PLANNING]: () => json(200, plan({ household: true, coordinatorId: SAM })) });
  expect(screen.getByText("Group type · Household")).toBeTruthy();
  expect(screen.getByText("Coordinator · Sam")).toBeTruthy();
  expect(screen.getByText(label("reminders"))).toBeTruthy();
  expect(screen.queryByText("Switch to Casual")).toBeNull();
  expect(screen.queryByText(label("transfer"))).toBeNull();
  expect(patches()).toHaveLength(0);
});
