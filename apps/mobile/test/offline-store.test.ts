import AsyncStorage from "@react-native-async-storage/async-storage";
import type { ExpenseWriteDto } from "@kitty/api-client";
import { clearUserCache, dropCache, readCache, writeCache } from "../src/offline/cache";
import { enqueue, listQueue, markFailed, removeItem } from "../src/offline/queue";

const body = (id: string): ExpenseWriteDto => ({
  id, description: "Petrol", category: "transport", currency: "ZAR", amountMinor: 20000, occurredOn: "2026-11-30",
  payers: [{ memberId: "m1", amountMinor: 20000 }], split: { method: "equal", participants: [{ memberId: "m1", value: null }] }, version: null,
} as ExpenseWriteDto);
const item = (id: string, key = `key-${id}`) => ({ id, groupId: "g1", groupName: "Braai", idempotencyKey: key, body: body(id) });

describe("offline cache", () => {
  it("write then read returns the data and savedAt", async () => {
    const before = Date.now();
    await writeCache("alice", "groups", [{ id: "g1" }]);
    const got = await readCache<{ id: string }[]>("alice", "groups");
    expect(got?.data).toEqual([{ id: "g1" }]);
    expect(got!.savedAt).toBeGreaterThanOrEqual(before);
  });

  it("another user reads null", async () => {
    await writeCache("alice", "groups", [1]);
    expect(await readCache("bob", "groups")).toBeNull();
  });

  it("clearUserCache removes only that user's cache", async () => {
    await writeCache("alice", "groups", [1]);
    await writeCache("alice", "group:g1", { a: 1 });
    await writeCache("bob", "groups", [2]);
    await enqueue("alice", item("e1"));
    await clearUserCache("alice");
    expect(await readCache("alice", "groups")).toBeNull();
    expect(await readCache("alice", "group:g1")).toBeNull();
    expect((await readCache("bob", "groups"))?.data).toEqual([2]);
    expect(await listQueue("alice")).toHaveLength(1); // the queue keeps its own rule
  });

  it("dropCache removes one entry", async () => {
    await writeCache("alice", "group:g1", 1);
    await dropCache("alice", "group:g1");
    expect(await readCache("alice", "group:g1")).toBeNull();
  });
});

describe("offline queue", () => {
  it("enqueue keeps order, id and key, and starts waiting", async () => {
    await enqueue("alice", item("e1"));
    await enqueue("alice", item("e2"));
    const q = await listQueue("alice");
    expect(q.map((i) => [i.id, i.idempotencyKey, i.state])).toEqual([["e1", "key-e1", "waiting"], ["e2", "key-e2", "waiting"]]);
    expect(q[0]!.body.id).toBe("e1");
  });

  it("enqueue twice with the same id stores one item", async () => {
    await enqueue("alice", item("e1"));
    await enqueue("alice", item("e1", "another-key"));
    const q = await listQueue("alice");
    expect(q).toHaveLength(1);
    expect(q[0]!.idempotencyKey).toBe("key-e1");
  });

  it("markFailed sets state and lastError; removeItem removes", async () => {
    await enqueue("alice", item("e1"));
    await enqueue("alice", item("e2"));
    await markFailed("alice", "e1", "Someone in this expense isn't in the group.");
    await removeItem("alice", "e2");
    const q = await listQueue("alice");
    expect(q).toEqual([expect.objectContaining({ id: "e1", state: "failed", lastError: "Someone in this expense isn't in the group." })]);
  });

  it("users are separate", async () => {
    await enqueue("alice", item("e1"));
    expect(await listQueue("bob")).toEqual([]);
  });

  it("concurrent enqueues don't lose items", async () => {
    await Promise.all(["a", "b", "c", "d"].map((id) => enqueue("alice", item(id))));
    expect((await listQueue("alice")).map((i) => i.id).sort()).toEqual(["a", "b", "c", "d"]);
  });
});

describe("corrupt storage", () => {
  it("reads as empty, not a crash", async () => {
    await AsyncStorage.setItem("kitty:alice:queue", "{bad");
    await AsyncStorage.setItem("kitty:alice:cache:groups", "[truncated");
    jest.spyOn(console, "warn").mockImplementation(() => {});
    expect(await listQueue("alice")).toEqual([]);
    expect(await readCache("alice", "groups")).toBeNull();
  });
});
