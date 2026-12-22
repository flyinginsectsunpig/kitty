import { expect, test } from "vitest";
import { onPlans, sceneReducer, showsFridge, type SceneData, type SceneEvent, type SceneState } from "@/lib/scene";

const data = (name: string) => ({ group: { name } }) as unknown as SceneData;
const name = (d: SceneData) => d.group.name;
const run = (events: SceneEvent[], from = "old"): SceneState => events.reduce(sceneReducer, { shown: data(from), latest: data(from), holds: 0, playing: null });
const note = { moment: null, message: "Saved" };

test("with nothing held, new data shows straight away", () => {
  expect(name(run([{ type: "data", data: data("new") }]).shown)).toBe("new");
});

test("held, new data waits; released, the latest shows at once", () => {
  const held = run([{ type: "hold" }, { type: "data", data: data("new") }]);
  expect(name(held.shown)).toBe("old");
  expect(name(held.latest)).toBe("new");
  expect(name(sceneReducer(held, { type: "release" }).shown)).toBe("new");
});

test("two holds need two releases", () => {
  const s = run([{ type: "hold" }, { type: "hold" }, { type: "data", data: data("new") }, { type: "release" }]);
  expect(name(s.shown)).toBe("old");
  expect(name(sceneReducer(s, { type: "release" }).shown)).toBe("new");
});

test("a play while holding keeps the old balance until done, even when more data arrives", () => {
  let s = run([{ type: "hold" }, { type: "play", note }, { type: "data", data: data("new") }, { type: "release" }]);
  expect(name(s.shown)).toBe("old");
  s = [{ type: "data", data: data("newer") }, { type: "data", data: data("newest") }].reduce<SceneState>((state, e) => sceneReducer(state, e as SceneEvent), s);
  expect(name(s.shown)).toBe("old");
  s = sceneReducer(s, { type: "done" });
  expect(name(s.shown)).toBe("newest");
  expect(s.playing).toBeNull();
});

test("a second play ends the first: the latest shows before the new one starts", () => {
  const first = run([{ type: "play", note }, { type: "data", data: data("new") }]);
  expect(name(first.shown)).toBe("old");
  const second = sceneReducer(first, { type: "play", note: { moment: null, message: "Again" } });
  expect(name(second.shown)).toBe("new");
  expect(second.playing?.message).toBe("Again");
});

test("done always shows the latest, so a moment that failed or was cut short leaves no stale balance", () => {
  const s = run([{ type: "hold" }, { type: "play", note }, { type: "data", data: data("new") }, { type: "done" }]);
  expect(name(s.shown)).toBe("new");
});

test("another group's data shows at once, whatever this one was holding or playing, and nothing of this one is kept", () => {
  const home = (id: string, name: string) => ({ group: { id, name } }) as unknown as SceneData;
  const start: SceneState = { shown: home("a", "Flat 4B"), latest: home("a", "Flat 4B"), holds: 0, playing: null };
  const busy = [{ type: "hold" }, { type: "hold" }, { type: "play", note }, { type: "data", data: home("a", "Flat 4B, newer") }] as SceneEvent[];
  const held = busy.reduce(sceneReducer, start);
  expect(name(held.shown)).toBe("Flat 4B");

  const moved = sceneReducer(held, { type: "data", data: home("b", "Beach house") });
  expect(moved).toEqual({ shown: home("b", "Beach house"), latest: home("b", "Beach house"), holds: 0, playing: null });
  // And Back again: the first group's latest, never the stale one it was holding.
  const back = sceneReducer(sceneReducer(moved, { type: "hold" }), { type: "data", data: home("a", "Flat 4B, newest") });
  expect(name(back.shown)).toBe("Flat 4B, newest");
  expect(back.holds).toBe(0);
});

test("the Plans tab is the group's planning page and what's under it, never another group's or a lookalike", () => {
  expect(onPlans("/groups/g1/planning", "g1")).toBe(true);
  expect(onPlans("/groups/g1/planning/anything", "g1")).toBe(true);
  for (const path of ["/groups/g1", "/groups/g1/settle", "/groups/g1/planningx", "/groups/g2/planning", "/groups/g10/planning", "/plans"]) {
    expect(onPlans(path, "g1")).toBe(false);
  }
});

test("only a household's Plans tab swaps the table for the fridge, and only once its plans were asked for", () => {
  const scene = (kind: string, fridge: SceneData["fridge"]) => ({ group: { id: "g1", kind } as SceneData["group"], fridge });
  const read = { rows: [], error: null };
  expect(showsFridge(scene("household", read), "/groups/g1/planning")).toBe(true);
  expect(showsFridge(scene("household", { rows: null, error: "Couldn't load your plans." }), "/groups/g1/planning")).toBe(true);
  // The casual table, Expenses and the other tabs keep the table.
  expect(showsFridge(scene("casual", read), "/groups/g1/planning")).toBe(false);
  expect(showsFridge(scene("household", read), "/groups/g1")).toBe(false);
  expect(showsFridge(scene("household", read), "/groups/g1/settle")).toBe(false);
  expect(showsFridge(scene("household", null), "/groups/g1/planning")).toBe(false);
  expect(showsFridge(scene("household", undefined), "/groups/g1/planning")).toBe(false);
});
