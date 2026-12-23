import type { PlainDraft } from "@kitty/core";
import { fireEvent, screen, waitFor } from "expo-router/testing-library";
import { Text } from "react-native";
import DraftLink from "../src/app/(app)/d/[id]";
import type { AiClient, AiResult } from "../src/ai";
import { fakeLedger, json, type Handler } from "./support/fake-ledger";
import { budget, G, groupRoutes, ME, planDetail, SAM } from "./support/group";
import { renderApp } from "./support/render-app";

const ID = "abcDEF123_-xyz7890";
const routes = {
  "(app)/d/[id]": DraftLink,
  "(app)/groups/[id]/index": () => <Text>Group home</Text>,
  "(app)/groups/[id]/expenses/new": () => <Text>Expense form</Text>,
};

const dinner: PlainDraft = {
  groupId: G,
  members: [
    { id: ME, displayName: "Zee" },
    { id: SAM, displayName: "Sam" },
  ],
  groups: [{ id: G, name: "Flat 4B" }],
  parsed: {},
  intent: "expense",
  issues: [],
  expense: {
    description: "Dinner",
    category: "food",
    currency: "ZAR",
    amountMinor: 45000,
    occurredOn: "2026-11-27",
    payerMemberId: ME,
    split: "equal",
    participants: [
      { memberId: ME, name: "me", amountMinor: null },
      { memberId: SAM, name: "Sam", amountMinor: null },
    ],
  },
};

function fakeAi(result: AiResult): AiClient & { opened: string[]; finished: string[] } {
  const opened: string[] = [];
  const finished: string[] = [];
  return {
    opened,
    finished,
    parse: async () => ({ error: "unexpected" }),
    resolve: async () => result,
    ask: async () => ({ error: "unexpected" }),
    draft: async (id) => (opened.push(id), result),
    finishDraft: async (id) => void finished.push(id),
    wrapped: async () => ({ error: "ai_unavailable" }),
  };
}

test("opens_the_card_from_the_link", async () => {
  const { client } = fakeLedger(groupRoutes({}));
  const ai = fakeAi({ draft: dinner });
  await renderApp(routes, client, `/d/${ID}`, ai);

  expect(await screen.findByText(/Dinner · R\s450,00/)).toBeTruthy();
  expect(screen.getByText("Your AI assistant filled this in. Nothing is saved until you tap Save.")).toBeTruthy();
  expect(screen.getByRole("header", { name: "Check and save" })).toBeTruthy();
  expect(ai.opened).toEqual([ID]);
});

test("shows_expired_message_on_draft_gone", async () => {
  const { client } = fakeLedger(groupRoutes({}));
  await renderApp(routes, client, `/d/${ID}`, fakeAi({ error: "draft_gone" }));

  expect(await screen.findByText("This draft has expired or was already used. Ask again in your chat.")).toBeTruthy();
});

test("finishes_the_draft_after_save", async () => {
  const { client, calls } = fakeLedger(groupRoutes({ [`POST /groups/${G}/expenses`]: () => json(201, {}) }));
  const ai = fakeAi({ draft: dinner });
  const { app } = await renderApp(routes, client, `/d/${ID}`, ai);

  await fireEvent.press(await screen.findByText("Save"));

  await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === `/groups/${G}/expenses`)).toBe(true));
  await waitFor(() => expect(ai.finished).toEqual([ID]));
  await waitFor(() => expect(app.getPathname()).toBe(`/groups/${G}`));
});

test("finishes_the_draft_when_edit_hands_it_to_the_form", async () => {
  // Saving from the full form happens elsewhere, so the link must stop working when the card hands the draft over:
  // otherwise opening it again shows the card, and Save adds the expense twice.
  const { client } = fakeLedger(groupRoutes({}));
  const ai = fakeAi({ draft: dinner });
  await renderApp(routes, client, `/d/${ID}`, ai);

  await fireEvent.press(await screen.findByText("Edit"));

  expect(await screen.findByText("Expense form")).toBeTruthy();
  await waitFor(() => expect(ai.finished).toEqual([ID]));
});

describe("an assistant's planning draft", () => {
  const POT = "aaaaaaaa-0000-4000-8000-000000000001";
  const LIST = "aaaaaaaa-0000-4000-8000-000000000002";
  const potPlan = { kind: "pot", action: "contribute", planId: POT, title: "Braai", currency: "ZAR", amountMinor: 20000, dueOn: null, custody: "holder", item: null };
  const listPlan = { kind: "list", action: "add_item", planId: LIST, title: "Woolies", currency: null, amountMinor: null, dueOn: null, custody: null, item: { text: "rusks", quantity: null } };
  const planning = (plan: unknown): PlainDraft => ({ ...dinner, intent: "planning", expense: undefined, planningMemberId: ME, planning: null, plan });
  const braai = { ...budget(POT, "Braai", "2026-12-01"), kind: "pot" as const, custody: "holder" as const, holderId: SAM, budgetPeriod: null };
  const woolies = { ...budget(LIST, "Woolies", "2026-12-01"), kind: "list" as const, targetMinor: null, remainingMinor: null, budgetPeriod: null };
  const planRoutes = (extra: Record<string, Handler> = {}) => groupRoutes({
    [`GET /groups/${G}/plans/${POT}`]: () => json(200, { ...planDetail(braai), version: 3 }),
    [`GET /groups/${G}/plans/${LIST}`]: () => json(200, { ...planDetail(woolies), version: 5 }),
    ...extra,
  });
  const withPlans = { ...routes, "(app)/(tabs)/plans": () => <Text>Plans</Text> };

  test("opening the link reads the draft only: the ledger isn't touched until Check, and nothing is written until Confirm", async () => {
    const { client, calls } = fakeLedger(planRoutes({ [`POST /groups/${G}/plans/${POT}/contributions`]: () => json(200, planDetail(braai)) }));
    const ai = fakeAi({ draft: planning(potPlan) });
    const { app } = await renderApp(withPlans, client, `/d/${ID}`, ai);

    expect(await screen.findByText(/^Add to pot · Braai · R\s200,00$/)).toBeTruthy();
    expect(screen.getByText("Record only money you actually gave the collector. No debt is created.")).toBeTruthy();
    expect(screen.getByText("Your AI assistant filled this in. Nothing is saved until you check it and tap Confirm.")).toBeTruthy();
    expect(calls).toEqual([]);
    expect(ai.opened).toEqual([ID]);

    await fireEvent.press(screen.getByText("Check and confirm"));
    await fireEvent.press(await screen.findByRole("button", { name: /^Confirm: Add to pot · Braai/ }));
    expect(await screen.findByText(/^Saved: you added R\s200,00 to Braai\.$/)).toBeTruthy();

    const posts = calls.filter((c) => c.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0]!.path).toBe(`/groups/${G}/plans/${POT}/contributions`);
    expect(posts[0]!.body).toEqual({ id: posts[0]!.headers.get("Idempotency-Key"), version: 3, amountMinor: 20000 });
    // Used: its link stops working, so opening it again can't offer a second Confirm.
    await waitFor(() => expect(ai.finished).toEqual([ID]));
    expect(screen.queryByRole("button", { name: /^Confirm/ })).toBeNull();

    await fireEvent.press(screen.getByText("Open Braai"));
    await waitFor(() => expect(app.getPathname()).toBe("/plans"));
  });

  test("a list item from the link adds one item to that list", async () => {
    const { client, calls } = fakeLedger(planRoutes({ [`POST /groups/${G}/plans/${LIST}/items`]: () => json(200, planDetail(woolies)) }));
    const ai = fakeAi({ draft: planning(listPlan) });
    await renderApp(routes, client, `/d/${ID}`, ai);

    await fireEvent.press(await screen.findByText("Check and confirm"));
    await fireEvent.press(await screen.findByRole("button", { name: "Confirm: Add to list · Woolies · rusks" }));
    expect(await screen.findByText("Saved: rusks is on Woolies.")).toBeTruthy();
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.body).toEqual({ id: post.headers.get("Idempotency-Key"), version: 5, text: "rusks", quantity: null });
  });

  test("a link opened by someone no longer in the group: refused at the check, nothing written, the link not used up", async () => {
    const { client, calls } = fakeLedger(planRoutes({ [`GET /groups/${G}`]: () => json(404, { code: "not_found" }) }));
    const ai = fakeAi({ draft: planning(potPlan) });
    await renderApp(routes, client, `/d/${ID}`, ai);

    await fireEvent.press(await screen.findByText("Check and confirm"));
    expect(await screen.findByText("This group or plan isn't available to you any more.")).toBeTruthy();
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
    expect(ai.finished).toEqual([]);
  });

  test.each([
    ["a malformed plan", planning({ ...listPlan, planId: "../groups" })],
    ["a reply that isn't a card", { hello: "rusks" } as unknown as PlainDraft],
  ])("%s opens nothing, and shows none of it", async (_, draft) => {
    const { client, calls } = fakeLedger(planRoutes());
    await renderApp(routes, client, `/d/${ID}`, fakeAi({ draft }));

    expect(await screen.findByText("This plan draft can't be used. Ask again, or add it in Plans.")).toBeTruthy();
    expect(screen.queryByText(/rusks/)).toBeNull();
    expect(screen.queryByText("Check and confirm")).toBeNull();
    expect(calls).toEqual([]);
  });
});
