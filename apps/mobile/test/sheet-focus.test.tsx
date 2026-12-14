import { fireEvent, screen, waitFor } from "expo-router/testing-library";
import { TextInput } from "react-native";
import { ME } from "./support/group";
import { openSlip, press, type } from "./support/host";
import { bill } from "./support/table";
import { tableServer } from "./support/table-server";

jest.mock("@microsoft/signalr", () => require("./support/fake-signalr"));
jest.mock("react-native-qrcode-svg", () => () => null);

const focus = (TextInput as unknown as { prototype: { focus: jest.Mock } }).prototype.focus;
const focused = () => focus.mock.contexts.map((box) => (box as { props: { accessibilityLabel: string } }).props.accessibilityLabel);
beforeEach(() => focus.mockClear());

// Android leaves the keyboard down when a box gets the cursor while its panel is still opening.
test.each<[string, () => Promise<unknown>, string]>([
  ["adding an item", () => press("Add item"), "Name"],
  ["another tip", () => fireEvent.press(screen.getByRole("radio", { name: "Other tip" })), "Your tip"],
])("%s: the keyboard comes up once the panel is there", async (_, open, box) => {
  await openSlip(tableServer(bill(1, { payerMemberId: ME, payerDisplayName: "Zee" })));
  await open();
  expect(screen.getByLabelText(box).props.autoFocus).toBeFalsy();
  expect(focused()).toEqual([]);
  await fireEvent(screen.getByTestId("sheet"), "show");
  await waitFor(() => expect(focused()).toEqual([box]));
});

test("Add another keeps the cursor in the next item, and so does opening the panel again", async () => {
  await openSlip(tableServer(bill(1, { payerMemberId: ME, payerDisplayName: "Zee" })));
  await press("Add item");
  await type("Name", "Malva");
  await type("Price", "65");
  await press("Add another");
  await waitFor(() => expect(screen.getByLabelText("Name").props).toMatchObject({ value: "", autoFocus: true }));
  await press("Close");
  await press("Add item");
  expect(screen.getByLabelText("Name").props.autoFocus).toBe(false);
});
