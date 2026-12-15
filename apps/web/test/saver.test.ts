import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createSaver } from "@/lib/saver";
import type { Saved } from "@/lib/saved";

let log: string[];
let n: number;
const make = () =>
  createSaver({
    hold: () => log.push("hold"),
    release: () => log.push("release"),
    refresh: () => log.push("refresh"),
    fresh: () => `key${++n}`,
    changed: (s) => log.push(s.busy ? "busy" : `idle${s.error ? `:${s.error}` : ""}`),
    describe: (code) => code,
    timeoutMs: 30_000,
  });
const ok: Saved<string> = { ok: true, data: "saved" };

beforeEach(() => {
  vi.useFakeTimers();
  log = [];
  n = 0;
});
afterEach(() => vi.useRealTimers());

test("holds while sending and lets go after success, which gets a fresh key next time", async () => {
  const saver = make();
  const keys: string[] = [];
  expect(await saver.save(async (k) => (keys.push(k), ok))).toBe("saved");
  await saver.save(async (k) => (keys.push(k), ok));
  expect(keys).toEqual(["key1", "key2"]);
  expect(log.slice(0, 4)).toEqual(["busy", "hold", "release", "idle"]);
  expect(log).not.toContain("refresh");
});

test("the hold is let go when send throws", async () => {
  const saver = make();
  expect(await saver.save(async () => { throw new Error("offline"); })).toBeNull();
  expect(log).toContain("release");
  expect(log).toContain("refresh");
});

test("a second press while one is on its way does nothing", async () => {
  const saver = make();
  let finish!: (r: Saved<string>) => void;
  const send = vi.fn(() => new Promise<Saved<string>>((r) => (finish = r)));
  const first = saver.save(send);
  expect(await saver.save(send)).toBeNull();
  expect(send).toHaveBeenCalledTimes(1);
  finish(ok);
  expect(await first).toBe("saved");
});

test("a lost reply keeps the key, refreshes, and says so; a refusal gets a fresh key and doesn't refresh", async () => {
  const saver = make();
  const keys: string[] = [];
  await saver.save(async (k) => { keys.push(k); throw new Error("lost"); });
  await saver.save(async (k) => (keys.push(k), { ok: false, error: "validation_failed" } as Saved<string>));
  await saver.save(async (k) => (keys.push(k), ok));
  expect(keys).toEqual(["key1", "key1", "key2"]);
  expect(log.filter((l) => l === "refresh")).toHaveLength(1);
  expect(log).toContain("idle:validation_failed");
});

test("unexpected and request_in_progress keep the key and refresh", async () => {
  const saver = make();
  const keys: string[] = [];
  for (const error of ["unexpected", "request_in_progress"])
    await saver.save(async (k) => (keys.push(k), { ok: false, error } as Saved<string>));
  expect(keys).toEqual(["key1", "key1"]);
  expect(log.filter((l) => l === "refresh")).toHaveLength(2);
});

test("after 30 seconds it counts as lost: the hold goes, the key stays, and pressing again works", async () => {
  const saver = make();
  const keys: string[] = [];
  const hung = saver.save((k) => (keys.push(k), new Promise<Saved<string>>(() => {})));
  await vi.advanceTimersByTimeAsync(29_999);
  expect(log).not.toContain("release");
  await vi.advanceTimersByTimeAsync(1);
  expect(await hung).toBeNull();
  expect(log).toContain("release");
  expect(log).toContain("refresh");
  await saver.save(async (k) => (keys.push(k), ok));
  expect(keys).toEqual(["key1", "key1"]);
});

test("a late answer from the timed-out try is told it is stale and changes nothing", async () => {
  const saver = make();
  let late!: (r: Saved<string>) => void;
  let signal!: AbortSignal;
  const hung = saver.save((_k, s) => ((signal = s), new Promise<Saved<string>>((r) => (late = r))));
  await vi.advanceTimersByTimeAsync(30_000);
  await hung;
  expect(signal.aborted).toBe(true);
  const keys: string[] = [];
  const second = saver.save(async (k) => (keys.push(k), ok));
  late(ok); // the first try's answer arrives now
  await second;
  const after = [...log];
  await vi.advanceTimersByTimeAsync(1000);
  expect(log).toEqual(after);
  expect(keys).toEqual(["key1"]);
  await saver.save(async (k) => (keys.push(k), ok));
  expect(keys).toEqual(["key1", "key2"]);
});
