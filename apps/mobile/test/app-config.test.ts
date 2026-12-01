import config from "../app.config";
import { colors } from "../src/theme";

test("Android's date dialog uses Kitty's orange, not the system teal", () => {
  const plugin = config.plugins?.find((p) => Array.isArray(p) && p[0] === "@react-native-community/datetimepicker");
  expect(plugin).toEqual(["@react-native-community/datetimepicker", { android: { datePicker: { colorAccent: { light: colors.brand600 } } } }]);
});
