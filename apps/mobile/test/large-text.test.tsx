import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { Avatar } from "../src/components/Avatar";
import { Button } from "../src/components/Button";
import Overview from "../src/app/(app)/groups/[id]/index";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import NewExpense from "../src/app/(app)/groups/[id]/expenses/new";
import { DebtCard } from "../src/groups/DebtCard";
import type { Standing } from "../src/groups/standing";
import { fakeLedger, json } from "./support/fake-ledger";
import { G, groupRoutes } from "./support/group";
import { renderApp } from "./support/render-app";

// With the phone's text at its largest (2×). Figures and sentences grow fully; these can't, or they'd be cut off.
const MOST = 1.2;

const routes = { "(app)/groups/[id]/_layout": GroupLayout, "(app)/groups/[id]/index": Overview, "(app)/groups/[id]/expenses/new": NewExpense };
const client = () =>
  fakeLedger(
    groupRoutes({
      [`GET /groups/${G}/balances`]: () => json(200, { currencies: [], converted: null }),
      [`GET /groups/${G}/table-sessions`]: () => json(200, []),
      [`GET /groups/${G}/recurring`]: () => json(200, []),
      [`GET /groups/${G}/expenses`]: () => json(200, { items: [], nextCursor: null }),
    }),
  ).client;

test("a face's letter keeps the size of its circle", async () => {
  await render(<Avatar name="Sam" />);
  expect(screen.getByText("S", { includeHiddenElements: true }).props.allowFontScaling).toBe(false);
});

test("a button's words stay in the middle when they take two lines", async () => {
  await render(<Button title="Save expense · R 98 765 432,10" onPress={() => {}} />);
  expect(StyleSheet.flatten(screen.getByText(/^Save expense/).props.style).textAlign).toBe("center");
});

test("the tabs and the round buttons stop growing before their words are cut off", async () => {
  await renderApp(routes, client(), `/groups/${G}`);
  expect((await screen.findByText("Overview")).props.maxFontSizeMultiplier).toBe(MOST);
  expect(screen.getByText("At the table").props.maxFontSizeMultiplier).toBe(MOST);
});

test("so do the ways to split", async () => {
  await renderApp(routes, client(), `/groups/${G}/expenses/new`);
  expect((await screen.findByText("Amounts")).props.maxFontSizeMultiplier).toBe(MOST);
});

test("who owes whom takes another line rather than lose a name", async () => {
  const rows = [{ key: "1", name: "Sam", text: "Sam owes Nomfundo", amount: "R 98 765 432,10" }];
  await render(<DebtCard standing={{ kind: "square" } as Standing} rows={rows} groupId={G} online />);
  expect(screen.getByText("Sam owes Nomfundo").props.numberOfLines).toBeUndefined();
});
