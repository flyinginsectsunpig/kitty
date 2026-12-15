import { expect, test } from "vitest";
import { sceneReducer, type SceneData, type SceneEvent, type SceneState } from "@/lib/scene";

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
