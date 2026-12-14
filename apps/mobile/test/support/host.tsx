import { act, fireEvent, screen } from "expo-router/testing-library";
import { Text } from "react-native";
import GroupLayout from "../../src/app/(app)/groups/[id]/_layout";
import NewExpense from "../../src/app/(app)/groups/[id]/expenses/new";
import NewTable from "../../src/app/(app)/groups/[id]/table/new";
import TableScreen from "../../src/app/(app)/groups/[id]/table/[sessionId]";
import { G } from "./group";
import { renderApp } from "./render-app";
import { S } from "./table";
import type { tableServer } from "./table-server";

export const hostRoutes = {
  "(app)/groups/[id]/_layout": GroupLayout,
  "(app)/groups/[id]/table/new": NewTable,
  "(app)/groups/[id]/table/[sessionId]": TableScreen,
  "(app)/groups/[id]/expenses/new": NewExpense,
  "(app)/groups/[id]/index": () => <Text>Group home</Text>,
};

/** Opens the host's slip: an empty one, or the server's bill when it has one. */
export async function openSlip(server: ReturnType<typeof tableServer>) {
  const { app } = await renderApp(hostRoutes, server.client, `/groups/${G}/table/${server.state.bill ? S : "new"}`);
  expect(await screen.findByTestId("slip")).toBeTruthy();
  await act(async () => {}); // what was answered before is loaded
  return app;
}

export const button = (name: string | RegExp) => screen.getByRole("button", { name });
export const isOff = (name: string | RegExp) => button(name).props.accessibilityState?.disabled === true;
export const press = (name: string | RegExp) => fireEvent.press(button(name));
export const type = (label: string | RegExp, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
