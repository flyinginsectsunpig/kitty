import type { WrappedDto } from "@kitty/api-client";
import { fireEvent, screen, waitFor } from "expo-router/testing-library";
import * as Sharing from "expo-sharing";
import { Text } from "react-native";
import { makeAiClient, type AiClient } from "../src/ai";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import Wrapped from "../src/app/(app)/groups/[id]/wrapped";
import { fakeLedger, json } from "./support/fake-ledger";
import { G, groupRoutes } from "./support/group";
import { renderApp } from "./support/render-app";

const routes = { "(app)/groups/[id]/_layout": GroupLayout, "(app)/groups/[id]/wrapped": Wrapped, "(app)/groups/[id]/index": () => <Text>Group home</Text> };
const R = (minor: number) => ({ currency: "ZAR", minor, text: `R ${minor / 100},00` });

const facts: WrappedDto = {
  groupName: "Flat 4B",
  from: null,
  to: null,
  firstOn: "2026-07-03",
  lastOn: "2026-07-06",
  empty: false,
  excludedCount: 0,
  group: {
    total: R(50000),
    count: 2,
    memberCount: 2,
    perPerson: R(25000),
    bigOne: { description: "Braai", amount: R(30000), paidBy: "Sam", date: "2026-07-04" },
    banker: { name: "Sam", percent: 60 },
    topCategory: { category: "food", total: R(50000) },
    busiestDay: null,
  },
  you: { share: R(25000), count: 2 },
};

const ai = (wrapped: AiClient["wrapped"]): AiClient => ({ wrapped } as unknown as AiClient);
const aiWords = ai(async () => ({ title: "The Braai Chronicles", lines: { total: "Two expenses, one legendary braai.", you: "nope" } }));

const ledgerWith = (body: WrappedDto = facts) => fakeLedger(groupRoutes({ [`GET /groups/${G}/wrapped`]: () => json(200, body) }));
const next = () => fireEvent.press(screen.getByRole("button", { name: "Next" }));

afterEach(() => jest.restoreAllMocks());

test("shows the title card then the moments in order", async () => {
  await renderApp(routes, ledgerWith().client, `/groups/${G}/wrapped`, aiWords);
  expect(await screen.findByText("The Braai Chronicles")).toBeTruthy();
  expect(screen.getByText("3 Jul 2026 – 6 Jul 2026")).toBeTruthy();
  await next();
  expect(screen.getByText("Two expenses, one legendary braai.")).toBeTruthy();
  await next();
  expect(screen.getByText("The big one: Braai, R 300,00, paid by Sam.")).toBeTruthy();
});

test("uses built-in lines when the AI fails", async () => {
  await renderApp(routes, ledgerWith().client, `/groups/${G}/wrapped`, ai(async () => ({ error: "ai_unavailable" })));
  expect(await screen.findByText("Flat 4B Wrapped")).toBeTruthy();
  await next();
  expect(screen.getByText("2 expenses, R 500,00 in all. That's about R 250,00 each.")).toBeTruthy();
});

test("your bit is always the built-in line", async () => {
  await renderApp(routes, ledgerWith().client, `/groups/${G}/wrapped`, aiWords);
  await screen.findByText("The Braai Chronicles");
  for (let i = 0; i < 4; i++) await next(); // title, total, big one, banker, where → you
  await next();
  expect(screen.getByText("You were in 2 of them. Your share: R 250,00.")).toBeTruthy();
  expect(screen.queryByText("nope")).toBeNull();
});

test("an empty range says so, and asks the AI nothing", async () => {
  const wrapped = jest.fn();
  const empty = { ...facts, empty: true, group: { ...facts.group, count: 0, bigOne: null, banker: null, topCategory: null } };
  await renderApp(routes, ledgerWith(empty).client, `/groups/${G}/wrapped`, ai(wrapped));
  expect(await screen.findByText("Nothing was spent in these dates.")).toBeTruthy();
  expect(wrapped).not.toHaveBeenCalled();
});

test("a preset asks the ledger for its dates", async () => {
  const { client, calls } = ledgerWith();
  await renderApp(routes, client, `/groups/${G}/wrapped`, aiWords);
  await screen.findByText("The Braai Chronicles");
  await fireEvent.press(screen.getByRole("button", { name: "This year" }));
  await waitFor(() => expect(new URLSearchParams(calls.at(-1)!.search).get("from")).toMatch(/^\d{4}-01-01$/));
});

test("share posts the card and opens the share sheet", async () => {
  const fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 }));
  await renderApp(routes, ledgerWith().client, `/groups/${G}/wrapped`, aiWords);
  await screen.findByText("The Braai Chronicles");
  await fireEvent.press(screen.getByRole("button", { name: "Share" }));

  await waitFor(() => expect(Sharing.shareAsync).toHaveBeenCalledWith(expect.stringMatching(/\.png$/), expect.objectContaining({ mimeType: "image/png" })));
  const [url, init] = fetchSpy.mock.calls[0]!;
  expect(String(url)).toMatch(/\/wrapped\/card$/);
  expect(JSON.parse(String(init!.body))).toEqual({
    title: "The Braai Chronicles",
    dates: "3 Jul 2026 – 6 Jul 2026",
    // Kitty's own lines, so each fact on the card carries its number whatever the AI wrote.
    facts: ["2 expenses, R 500,00 in all. That's about R 250,00 each.", "The big one: Braai, R 300,00, paid by Sam.", "Sam covered 60% of everything. Legend."],
  });
});

test("each moment shows its big fact from the ledger, even when the AI's line has no number", async () => {
  const words = ai(async () => ({ title: "T", lines: { banker: "Sam, undisputed hero of the tab." } }));
  await renderApp(routes, ledgerWith().client, `/groups/${G}/wrapped`, words);
  await screen.findByText("T");
  for (let i = 0; i < 3; i++) await next(); // total, big one, banker
  expect(screen.getByText("Sam, undisputed hero of the tab.")).toBeTruthy();
  expect(screen.getByText("60%")).toBeTruthy();
});

test("an empty range explains expenses with no exchange rate", async () => {
  const empty = { ...facts, empty: true, excludedCount: 2, group: { ...facts.group, count: 0, bigOne: null, banker: null, topCategory: null } };
  await renderApp(routes, ledgerWith(empty).client, `/groups/${G}/wrapped`, aiWords);
  expect(await screen.findByText("Nothing was spent in these dates. 2 expenses have no exchange rate yet.")).toBeTruthy();
});

test("says it's loading while the story is on its way", async () => {
  const { client } = fakeLedger(groupRoutes({ [`GET /groups/${G}/wrapped`]: () => new Promise<Response>(() => {}) }));
  await renderApp(routes, client, `/groups/${G}/wrapped`, aiWords);
  expect(await screen.findByLabelText("Loading")).toBeTruthy();
});

test("the AI's words give up after six seconds, so the story never waits on them", async () => {
  jest.useFakeTimers();
  try {
    const hang = (_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    const pending = makeAiClient("http://ai.test", async () => "t", hang as typeof fetch).wrapped(G);
    await jest.advanceTimersByTimeAsync(6000);
    await expect(pending).resolves.toEqual({ error: "ai_unavailable" });
  } finally {
    jest.useRealTimers();
  }
});
