import type { ExpenseWriteDto } from "@kitty/api-client";
import { enqueue, listQueue, removeItem } from "../src/offline/queue";
import { discard, syncQueue } from "../src/offline/sync";
import { fakeLedger, json } from "./support/fake-ledger";

const GROUP = "11111111-1111-4111-8111-111111111111";
const PATH = `/groups/${GROUP}/expenses`;
const body = (id: string): ExpenseWriteDto => ({
  id, description: `Expense ${id}`, category: "food", currency: "ZAR", amountMinor: 1000, occurredOn: "2026-11-30",
  payers: [{ memberId: "m1", amountMinor: 1000 }], split: { method: "equal", participants: [{ memberId: "m1", value: null }] }, version: null,
} as ExpenseWriteDto);
const queue = (...ids: string[]) =>
  ids.reduce((p, id) => p.then(() => enqueue("alice", { id, groupId: GROUP, groupName: "Braai", idempotencyKey: `key-${id}`, body: body(id) })), Promise.resolve());

/** A ledger whose answers to POST …/expenses are scripted in order. */
function scripted(...answers: Array<number | "throw" | { status: number; code: string }>) {
  const left = [...answers];
  return fakeLedger({
    [`POST ${PATH}`]: async () => {
      const a = left.shift() ?? 201;
      if (a === "throw") throw new TypeError("Network request failed");
      if (typeof a === "number") return a < 300 ? json(a, {}) : json(a, { code: "unexpected" });
      return json(a.status, { code: a.code });
    },
  });
}

it("2xx removes the item, sending its id and Idempotency-Key unchanged", async () => {
  await queue("e1");
  const { client, calls } = scripted(201);
  expect(await syncQueue("alice", client)).toEqual({ sent: 1, failed: 0, stoppedOnNetwork: false });
  expect(await listQueue("alice")).toEqual([]);
  expect(calls[0]!.headers.get("Idempotency-Key")).toBe("key-e1");
  expect(calls[0]!.body.id).toBe("e1");
});

it("409 already_exists means it landed: removed", async () => {
  await queue("e1");
  const { client } = scripted({ status: 409, code: "already_exists" });
  expect((await syncQueue("alice", client)).sent).toBe(1);
  expect(await listQueue("alice")).toEqual([]);
});

it("another 4xx marks it failed with the ledger's message, and the pass goes on", async () => {
  await queue("e1", "e2");
  const { client } = scripted({ status: 400, code: "validation_failed" }, 201);
  expect(await syncQueue("alice", client)).toEqual({ sent: 1, failed: 1, stoppedOnNetwork: false });
  const q = await listQueue("alice");
  expect(q).toEqual([expect.objectContaining({ id: "e1", state: "failed" })]);
  expect(q[0]!.lastError).toBeTruthy();
});

it("5xx keeps it waiting and stops the pass", async () => {
  await queue("e1", "e2");
  const { client, calls } = scripted(503);
  expect(await syncQueue("alice", client)).toEqual({ sent: 0, failed: 0, stoppedOnNetwork: true });
  expect((await listQueue("alice")).map((i) => [i.id, i.state])).toEqual([["e1", "waiting"], ["e2", "waiting"]]);
  expect(calls).toHaveLength(1);
});

it("a dropped connection keeps it waiting and stops", async () => {
  await queue("e1", "e2");
  const { client, calls } = scripted("throw");
  expect((await syncQueue("alice", client)).stoppedOnNetwork).toBe(true);
  expect(await listQueue("alice")).toHaveLength(2);
  expect(calls).toHaveLength(1);
});

it("items go oldest first, and failed ones aren't resent", async () => {
  await queue("a", "b", "c");
  const first = scripted({ status: 400, code: "validation_failed" }, 201, 201);
  await syncQueue("alice", first.client);
  expect(first.calls.map((c) => c.body.id)).toEqual(["a", "b", "c"]);
  const second = scripted();
  await syncQueue("alice", second.client);
  expect(second.calls).toHaveLength(0); // "a" stays failed until discarded
});

it("two syncs at once send each item once", async () => {
  await queue("e1", "e2");
  const { client, calls } = scripted(201, 201, 201, 201);
  await Promise.all([syncQueue("alice", client), syncQueue("alice", client)]);
  expect(calls.map((c) => c.body.id)).toEqual(["e1", "e2"]);
  expect(await listQueue("alice")).toEqual([]);
});

it("after a crash before removal, the replay keeps its key and is removed on 2xx or 409", async () => {
  // The server accepted e1, but the app died before removing it: next start, it's sent again with the same key.
  await queue("e1", "e2");
  const { client, calls } = scripted(200, { status: 409, code: "already_exists" });
  await syncQueue("alice", client);
  expect(calls.map((c) => c.headers.get("Idempotency-Key"))).toEqual(["key-e1", "key-e2"]);
  expect(await listQueue("alice")).toEqual([]);
});

it("discard during a sync waits for it, then removes", async () => {
  await queue("e1", "e2");
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const { client } = fakeLedger({ [`POST ${PATH}`]: async () => (await gate, json(503, { code: "unexpected" })) });
  const sync = syncQueue("alice", client);
  const discarding = discard("alice", "e2");
  let discarded = false;
  void discarding.then(() => (discarded = true));
  await new Promise((r) => setTimeout(r, 10));
  expect(discarded).toBe(false); // waits for the sync in flight
  release();
  await sync;
  await discarding;
  expect((await listQueue("alice")).map((i) => i.id)).toEqual(["e1"]);
});

it("removeItem is still usable directly", async () => {
  await queue("e1");
  await removeItem("alice", "e1");
  expect(await listQueue("alice")).toEqual([]);
});
