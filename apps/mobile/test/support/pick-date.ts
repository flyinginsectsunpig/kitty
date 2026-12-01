import { fireEvent, screen } from "expo-router/testing-library";

type Opened = { onValueChange: (e: { type: string }, date: Date) => void; onDismiss: () => void };

const picker = () => jest.requireMock("@react-native-community/datetimepicker").DateTimePickerAndroid.open as jest.Mock;

/** Opens the date field labelled `label` and chooses `iso` ("YYYY-MM-DD") in the (mocked) Android date dialog. */
export async function pickDate(label: string, iso: string) {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  picker().mockImplementationOnce(({ onValueChange }: Opened) => onValueChange({ type: "set" }, new Date(y, m - 1, d)));
  await fireEvent.press(screen.getByLabelText(label));
}

/** Opens the date field and closes the dialog without choosing. */
export async function cancelDate(label: string) {
  picker().mockImplementationOnce(({ onDismiss }: Opened) => onDismiss());
  await fireEvent.press(screen.getByLabelText(label));
}
