import { router, type Href } from "expo-router";
import { act, fireEvent, renderRouter, screen } from "expo-router/testing-library";
import type { ReactNode } from "react";
import { StyleSheet, Text } from "react-native";
import { BandPage } from "../src/components/BandPage";
import { RoundButton } from "../src/components/RoundButton";
import { Sheet } from "../src/components/Sheet";
import { useGoBack } from "../src/hooks/useGoBack";
import { inBox } from "../src/lib/amount";
import { fakeKeyboard } from "./support/keyboard";

const show = (node: ReactNode) => renderRouter({ index: () => <>{node}</> }, { initialUrl: "/" });

function Page({ to }: { to: Href }) {
  return (
    <BandPage band="#e0f2fe" title="Your pay" onBack={useGoBack(to)}>
      <Text>Inside</Text>
    </BandPage>
  );
}
const pages = { home: () => <Text>Home page</Text>, personal: () => <Text>Personal page</Text>, pay: () => <Page to="/personal" /> };

test("the title is a header on the band's colour", async () => {
  await show(<Page to="/personal" />);
  expect(screen.getByRole("header", { name: "Your pay" })).toBeTruthy();
  expect(StyleSheet.flatten(screen.getByTestId("band").props.style).backgroundColor).toBe("#e0f2fe");
});

test("back goes to where you came from", async () => {
  const app = await renderRouter(pages, { initialUrl: "/home" });
  await act(async () => router.push("/pay"));
  await fireEvent.press(screen.getByRole("button", { name: "Back" }));
  expect(app.getPathname()).toBe("/home");
});

test("opened from a link, back goes to the fallback", async () => {
  const app = await renderRouter(pages, { initialUrl: "/pay" });
  await fireEvent.press(screen.getByRole("button", { name: "Back" }));
  expect(app.getPathname()).toBe("/personal");
});

test("a page without anywhere to go back to has no arrow", async () => {
  await show(
    <BandPage band="#e0f2fe" title="Me">
      <Text>Inside</Text>
    </BandPage>,
  );
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
});

test("the fixed bottom rises with the keyboard", async () => {
  const keyboard = fakeKeyboard();
  await show(
    <BandPage band="#e0f2fe" title="Me" footer={<Text>Save</Text>}>
      <Text>Inside</Text>
    </BandPage>,
  );
  const bottom = () => StyleSheet.flatten(screen.getByTestId("band-footer").props.style).paddingBottom as number;
  await fireEvent(screen.getByTestId("band-page"), "layout", { nativeEvent: { layout: { height: 800 } } });
  const before = bottom();
  await keyboard.up(500);
  expect(bottom()).toBeGreaterThanOrEqual(300);
  await keyboard.down();
  expect(bottom()).toBe(before);
});

test("a panel closes with ×, the space around it, and the phone's back button", async () => {
  const closed = jest.fn();
  await show(
    <Sheet title="Who's paying?" open onClose={closed}>
      <Text>Sam</Text>
    </Sheet>,
  );
  expect(screen.getByRole("header", { name: "Who's paying?" })).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "Close" }));
  await fireEvent.press(screen.getByTestId("sheet-backdrop", { includeHiddenElements: true }));
  await fireEvent(screen.getByTestId("sheet"), "requestClose");
  expect(closed).toHaveBeenCalledTimes(3);
});

test("a closed panel isn't there", async () => {
  await show(
    <Sheet title="Who's paying?" open={false} onClose={() => {}}>
      <Text>Sam</Text>
    </Sheet>,
  );
  expect(screen.queryByText("Sam", { includeHiddenElements: true })).toBeNull();
});

test("a round button that's the next step is orange, and one that's off can't be pressed", async () => {
  const pressed = jest.fn();
  await show(
    <>
      <RoundButton icon="plus" label="Add item" lit onPress={pressed} />
      <RoundButton icon="table" label="Scan slip" disabled onPress={pressed} />
    </>,
  );
  expect(StyleSheet.flatten(screen.getByTestId("round-plus").props.style).backgroundColor).toBe("#ea580c");
  expect(StyleSheet.flatten(screen.getByTestId("round-table").props.style).backgroundColor).toBe("#ffffff");
  await fireEvent.press(screen.getByRole("button", { name: "Scan slip" }));
  expect(pressed).not.toHaveBeenCalled();
});

test("amounts in boxes are written like everywhere else", () => {
  expect(inBox(10000, "ZAR")).toBe("100,00");
  expect(inBox(1000, "JPY")).toBe("1000");
});
