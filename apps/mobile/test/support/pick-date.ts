import { fireEvent, screen } from "expo-router/testing-library";

const picker = () => jest.requireMock("@react-native-community/datetimepicker").DateTimePickerAndroid.open as jest.Mock;

/** Opens the date field labelled `label` and chooses `iso` ("YYYY-MM-DD") in the (mocked) Android date dialog. */
export async function pickDate(label: string, iso: string) {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  picker().mockImplementationOnce(({ onChange }: { onChange: (e: { type: string }, date?: Date) => void }) =>
    onChange({ type: "set" }, new Date(y, m - 1, d)),
  );
  await fireEvent.press(screen.getByLabelText(label));
}

/** Opens the date field and closes the dialog without choosing. */
export async function cancelDate(label: string) {
  picker().mockImplementationOnce(({ onChange }: { onChange: (e: { type: string }) => void }) => onChange({ type: "dismissed" }));
  await fireEvent.press(screen.getByLabelText(label));
}
