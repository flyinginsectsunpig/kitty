import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { GROUP_KINDS, groupDefaults, groupEntry, groupKindSwitch, groupKindSwitchError, isGroupKind } from "../src/group/kind.ts";

// Runs under plain `node --test`; the package's Vitest run also collects *.test.mjs, so hand it its own runner there.
const { describe, test } = process.env.VITEST ? await import("vitest") : await import("node:test");

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const casual = groupDefaults("casual");
const household = groupDefaults("household");
const invalid = ["Casual", "HOUSEHOLD", " casual", "household ", "", "personal", "friends", null, undefined, 0, 1, true,
  {}, ["casual"], { kind: "casual" }, new String("casual"), Symbol("casual")];

function assertDeepFrozen(value, path = "defaults") {
  if (!value || typeof value !== "object") return;
  assert.ok(Object.isFrozen(value), `${path} is frozen`);
  for (const [k, v] of Object.entries(value)) assertDeepFrozen(v, `${path}.${k}`);
}

function keysDeep(value, out = []) {
  if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) { out.push(k); keysDeep(v, out); }
  return out;
}

describe("group kinds", () => {
  test("are exactly casual and household, and the list can't be changed", () => {
    assert.deepEqual([...GROUP_KINDS], ["casual", "household"]);
    assert.ok(Object.isFrozen(GROUP_KINDS));
    assert.throws(() => GROUP_KINDS.push("personal"), TypeError);
  });

  test("the guard accepts each kind", () => {
    for (const kind of GROUP_KINDS) assert.equal(isGroupKind(kind), true);
  });

  test("the guard rejects anything else, with no coercion of case, spacing or wrappers", () => {
    for (const value of invalid) assert.equal(isGroupKind(value), false, String(typeof value === "symbol" ? "symbol" : value));
  });

  test("defaults for an unknown kind throw instead of falling back to one", () => {
    for (const value of invalid) assert.throws(() => groupDefaults(value), { name: "TypeError", message: /Unknown group kind/ });
  });

  test("the error names the bad word but not the contents of non-strings", () => {
    assert.throws(() => groupDefaults("personal"), { message: 'Unknown group kind: "personal"' });
    assert.throws(() => groupDefaults({ secret: "x" }), { message: "Unknown group kind: object" });
  });
});

describe("casual", () => {
  test("opens on the table with expenses first and splits equally", () => {
    assert.equal(casual.kind, "casual");
    assert.equal(casual.home, "table");
    assert.equal(casual.sections[0], "expenses");
    assert.deepEqual(casual.split, { method: "equal", previewBeforeConfirm: false });
    assert.equal(casual.wording.name, "Casual");
    assert.equal(casual.wording.home, "Table");
  });

  test("suggests a trip pot, a trip budget and a bring list, in that order", () => {
    assert.deepEqual(casual.suggestions.map((s) => [s.id, s.shape, s.title]), [
      ["trip-pot", "pot", "Trip pot"],
      ["trip-budget", "budget", "Trip budget"],
      ["bring-list", "list", "Bring list"],
    ]);
    assert.ok(casual.suggestions.every((s) => !s.monthly && s.scope === "group"));
  });

  test("keeps fun features among the sections", () => {
    assert.equal(casual.fun.placement, "sections");
  });
});

describe("household", () => {
  test("opens on the fridge with plans first", () => {
    assert.equal(household.kind, "household");
    assert.equal(household.home, "fridge");
    assert.equal(household.sections[0], "plans");
    assert.equal(household.wording.name, "Household");
    assert.equal(household.wording.home, "Fridge");
  });

  test("splits by proportional shares and shows them before anything is confirmed", () => {
    assert.deepEqual(household.split, { method: "shares", previewBeforeConfirm: true });
  });

  test("suggests monthly rent and utilities bills, a monthly grocery budget, a shopping list and a house pot, in that order", () => {
    assert.deepEqual(household.suggestions.map((s) => [s.id, s.shape, s.title, s.monthly]), [
      ["rent", "bill", "Rent", true],
      ["utilities", "bill", "Utilities", true],
      ["grocery-budget", "budget", "Monthly groceries", true],
      ["shopping-list", "list", "Shopping list", false],
      ["house-pot", "pot", "House pot", false],
      ["bill-reminder", "reminder", "Remind me when a bill is due", false],
    ]);
  });

  test("puts fun features in More", () => {
    assert.equal(household.fun.placement, "more");
    assert.ok(household.sections.includes("more"));
  });
});

describe("bill due reminders", () => {
  test("are only ever a per-person suggestion, offered last, never a group setting", () => {
    const reminders = household.suggestions.filter((s) => s.shape === "reminder");
    assert.equal(reminders.length, 1);
    assert.equal(reminders[0].scope, "me");
    assert.equal(household.suggestions.at(-1), reminders[0]);
    for (const d of [casual, household]) {
      for (const s of d.suggestions) assert.equal(s.scope === "me", s.shape === "reminder", s.id);
    }
  });

  test("casual groups aren't offered one", () => {
    assert.ok(!casual.suggestions.some((s) => s.shape === "reminder"));
  });
});

describe("suggestions", () => {
  test("carry no amounts, members, permissions or switches that could act on their own", () => {
    for (const d of [casual, household]) {
      for (const s of d.suggestions) assert.deepEqual(Object.keys(s).sort(), ["id", "monthly", "scope", "shape", "title"], s.id);
    }
  });

  test("have ids unique within each kind and only use known shapes", () => {
    const shapes = ["pot", "budget", "bill", "list", "reminder"];
    for (const d of [casual, household]) {
      assert.equal(new Set(d.suggestions.map((s) => s.id)).size, d.suggestions.length);
      for (const s of d.suggestions) assert.ok(shapes.includes(s.shape), s.shape);
      for (const s of d.suggestions) assert.ok(s.shape === "reminder" || d.planShapes.includes(s.shape), s.id);
    }
  });
});

describe("feature availability is the same for both kinds", () => {
  test("both offer exactly the pot, budget, bill and list plan shapes, in that order", () => {
    for (const d of [casual, household]) assert.deepEqual([...d.planShapes], ["pot", "budget", "bill", "list"]);
  });

  test("neither offers a goal or a collection anywhere", () => {
    for (const d of [casual, household]) assert.doesNotMatch(JSON.stringify(d), /"(goal|collection)"/);
  });

  test("both have the same sections, only in a different order", () => {
    assert.deepEqual([...casual.sections].sort(), [...household.sections].sort());
    assert.deepEqual([...casual.sections].sort(), ["activity", "expenses", "more", "people", "plans", "settle"]);
    assert.notDeepEqual(casual.sections, household.sections);
  });

  test("both use the same words for Settle up, People and Activity", () => {
    assert.deepEqual(casual.wording.sections, household.wording.sections);
    assert.equal(casual.wording.sections.settle, "Settle up");
    assert.equal(casual.wording.sections.people, "People");
    assert.equal(casual.wording.sections.activity, "Activity");
    for (const d of [casual, household]) for (const s of d.sections) assert.ok(d.wording.sections[s], s);
  });

  test("both keep the table bill, roulette and wrapped; household only moves them to More", () => {
    assert.deepEqual([...casual.fun.features], ["table", "roulette", "wrapped"]);
    assert.equal(household.fun.placement, "more");
    assert.deepEqual(household.fun.features, casual.fun.features);
  });
});

describe("the defaults", () => {
  test("are the same value on every call, for each kind", () => {
    assert.equal(groupDefaults("casual"), casual);
    assert.equal(groupDefaults("household"), household);
    assert.notEqual(casual, household);
  });

  test("are frozen all the way down", () => {
    assertDeepFrozen(casual);
    assertDeepFrozen(household);
  });

  test("can't be changed by a caller, so the next caller sees the originals", () => {
    const before = JSON.stringify([casual, household]);
    assert.throws(() => { casual.home = "fridge"; }, TypeError);
    assert.throws(() => { household.split.method = "equal"; }, TypeError);
    assert.throws(() => { household.suggestions.push({ id: "auto-pay" }); }, TypeError);
    assert.throws(() => { casual.planShapes.pop(); }, TypeError);
    assert.throws(() => { casual.wording.sections.settle = "Pay now"; }, TypeError);
    assert.equal(JSON.stringify([groupDefaults("casual"), groupDefaults("household")]), before);
  });

  test("don't share nested objects between kinds", () => {
    assert.notEqual(casual.planShapes, household.planShapes);
    assert.notEqual(casual.wording.sections, household.wording.sections);
    assert.notEqual(casual.fun.features, household.fun.features);
  });

  test("hold no money or authorization data", () => {
    for (const d of [casual, household]) {
      for (const key of keysDeep(d)) assert.doesNotMatch(key, /amount|minor|currency|member|role|permission|coordinator|auto|subscri/i, key);
    }
  });
});

describe("opening a group", () => {
  const casualEntry = { pathname: "/groups/[id]", path: "/groups/g1" };

  test("a household opens on its plans", () => {
    assert.deepEqual(groupEntry({ id: "g1", kind: "household" }), { pathname: "/groups/[id]/planning", path: "/groups/g1/planning" });
  });

  test("a casual group opens on the group itself", () => {
    assert.deepEqual(groupEntry({ id: "g1", kind: "casual" }), casualEntry);
  });

  test("a group cached before kinds, or of a kind this app doesn't know, opens as a casual one does", () => {
    assert.deepEqual(groupEntry({ id: "g1" }), casualEntry);
    for (const kind of invalid) assert.deepEqual(groupEntry({ id: "g1", kind }), casualEntry);
  });

  test("a group id stays one segment of the path", () => {
    const id = "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f";
    assert.equal(groupEntry({ id, kind: "casual" }).path, `/groups/${id}`);
    assert.equal(groupEntry({ id, kind: "household" }).path, `/groups/${id}/planning`);
    assert.equal(groupEntry({ id: "a/../b?c#d", kind: "household" }).path, "/groups/a%2F..%2Fb%3Fc%23d/planning");
  });
});

describe("switching kinds", () => {
  const invites = "Open invites to this group expire. Send new ones after switching.";
  const creator = "Only the person who created the group can make it a household.";
  const coordinator = "Only the coordinator can switch a household back to Casual, and only once every pot is empty.";

  test("to Household names it, says what changes, and offers a way to keep Casual", () => {
    assert.deepEqual(groupKindSwitch("household"), {
      to: "household", offer: "Switch to Household", title: "Switch to Household?", consequences: [invites, creator, coordinator],
      confirm: "Yes, switch to Household", keep: "Keep Casual", done: "This group is now Household.",
    });
  });

  test("to Casual leads with who may go back and when, and offers a way to keep Household", () => {
    assert.deepEqual(groupKindSwitch("casual"), {
      to: "casual", offer: "Switch to Casual", title: "Switch to Casual?", consequences: [invites, coordinator, creator],
      confirm: "Yes, switch to Casual", keep: "Keep Household", done: "This group is now Casual.",
    });
  });

  test("is frozen, so one screen can't change what another says", () => {
    assertDeepFrozen(groupKindSwitch("household"));
    assertDeepFrozen(groupKindSwitch("casual"));
  });

  test("throws for anything but a kind rather than guessing one", () => {
    for (const value of invalid) assert.throws(() => groupKindSwitch(value), { name: "TypeError", message: /Unknown group kind/ });
  });
});

describe("a switch that didn't happen", () => {
  test("a refusal says who may make a household, and who may switch back", () => {
    assert.equal(groupKindSwitchError(403, "household"), "Only the person who created this group can make it a household.");
    assert.equal(groupKindSwitchError(403, "casual"), "Only the coordinator can switch this household back to Casual.");
  });

  test("a conflict asks to empty the pots before going back, or to check a group that changed", () => {
    assert.equal(groupKindSwitchError(409, "casual"), "Empty every pot first, then switch back to Casual. Refresh to check what's still held.");
    assert.equal(groupKindSwitchError(409, "household"), "This group changed. Refresh and check its type before trying again.");
  });

  test("a group that's gone, an ended session and no connection each say what to do next", () => {
    for (const to of GROUP_KINDS) {
      assert.equal(groupKindSwitchError(404, to), "This group is no longer available to you.");
      assert.equal(groupKindSwitchError(401, to), "Your session ended. Sign in again, then try the switch again.");
      assert.equal(groupKindSwitchError(0, to), "Couldn't reach Kitty. Check your connection, then refresh to see whether the group switched.");
    }
  });

  test("anything else asks for a refresh, without passing on the status", () => {
    for (const status of [400, 422, 429, 500, 503]) {
      for (const to of GROUP_KINDS) assert.equal(groupKindSwitchError(status, to), "Kitty couldn't switch this group. Refresh and try again.");
    }
  });
});

describe("the module", () => {
  test("imports nothing, so Node and both apps can load it as is", () => {
    assert.doesNotMatch(source("../src/group/kind.ts"), /^\s*import\b|\brequire\(|\bimport\(/m);
  });

  test("is exported from the package barrel", () => {
    assert.match(source("../src/index.ts"), /^export \* from "\.\/group\/kind";$/m);
  });
});
