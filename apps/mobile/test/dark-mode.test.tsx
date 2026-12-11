import { render } from "@testing-library/react-native";
import { screen } from "expo-router/testing-library";
import * as RN from "react-native";
import { Text } from "react-native";
import GroupsIndex from "../src/app/(app)/(tabs)/groups";
import { Avatar } from "../src/components/Avatar";
import { dark } from "../src/theme";
import { fakeLedger, json } from "./support/fake-ledger";
import { renderApp } from "./support/render-app";

afterEach(() => jest.restoreAllMocks());

test("in dark mode the groups list draws on the dark page with dark cards and readable balances", async () => {
  jest.spyOn(RN, "useColorScheme").mockReturnValue("dark");
  const { client } = fakeLedger({
    "GET /groups": () => json(200, [{ id: "g1", name: "Flat 4B", baseCurrency: "ZAR", memberCount: 3, myNet: [{ currency: "ZAR", netMinor: 12345 }] }]),
  });
  await renderApp({ "(app)/(tabs)/groups": GroupsIndex, "(app)/groups/[id]/index": () => <Text>Group home</Text> }, client, "/groups");

  expect(await screen.findByText("Flat 4B")).toHaveStyle({ color: dark.text });
  expect(screen.getByTestId("screen")).toHaveStyle({ backgroundColor: dark.bg });
  expect(screen.getByText(/^You're owed/)).toHaveStyle({ color: dark.owed });
});

test("in dark mode avatars sit on a neutral circle with a coloured letter", async () => {
  jest.spyOn(RN, "useColorScheme").mockReturnValue("dark");
  const names = ["Ann", "Ben", "Cat", "Dee", "Eve", "Fay"]; // enough to land on every tint
  await render(<>{names.map((n) => <Avatar key={n} name={n} />)}</>);
  const circles = screen.getAllByTestId("avatar", { includeHiddenElements: true });
  expect(circles).toHaveLength(names.length);
  for (const circle of circles) expect(circle).toHaveStyle({ backgroundColor: dark.subtle });
});
