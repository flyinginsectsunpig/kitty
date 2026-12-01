import { render } from "@testing-library/react-native";
import * as RN from "react-native";
import { Text } from "react-native";
import { AppearanceShell, navigationTheme } from "../src/appearance";
import { dark, light } from "../src/theme";

const systemUi = () => jest.requireMock("expo-system-ui").setBackgroundColorAsync as jest.Mock;
const scheme = (value: "light" | "dark") => jest.spyOn(RN, "useColorScheme").mockReturnValue(value);
afterEach(() => {
  jest.restoreAllMocks();
  systemUi().mockClear();
});

test("navigation headers and backgrounds use the dark palette in dark mode", () => {
  const t = navigationTheme("dark");
  expect(t.dark).toBe(true);
  expect(t.colors).toMatchObject({ background: dark.bg, card: dark.card, text: dark.text, border: dark.border, primary: dark.brand600 });
});

test("and the light palette otherwise", () => {
  const t = navigationTheme("light");
  expect(t.dark).toBe(false);
  expect(t.colors).toMatchObject({ background: light.bg, card: light.card, text: light.text, border: light.border, primary: light.brand600 });
});

test("the window behind the app is painted with the page colour for the setting", async () => {
  scheme("dark");
  await render(
    <AppearanceShell>
      <Text>app</Text>
    </AppearanceShell>,
  );
  expect(systemUi()).toHaveBeenCalledWith(dark.bg);
});
