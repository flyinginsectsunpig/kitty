import { render } from "@testing-library/react-native";
import { fireEvent, screen } from "expo-router/testing-library";
import { useState } from "react";
import { DateField } from "../src/components/DateField";
import { cancelDate, pickDate } from "./support/pick-date";

const picker = () => jest.requireMock("@react-native-community/datetimepicker").DateTimePickerAndroid.open as jest.Mock;

function Harness({ initial, optional, disabled }: { initial: string; optional?: boolean; disabled?: boolean }) {
  const [value, setValue] = useState(initial);
  return <DateField label="Date" value={value} onChange={setValue} optional={optional} disabled={disabled} />;
}

beforeEach(() => picker().mockReset());

test("shows the date in words and opens the calendar on it", async () => {
  await render(<Harness initial="2025-03-04" />);
  expect(screen.getByText("4 Mar 2025")).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("Date"));
  const opened = picker().mock.calls[0]![0];
  expect(opened.mode).toBe("date");
  expect(opened.onChange).toBeUndefined(); // deprecated in datetimepicker 9: onValueChange and onDismiss instead
  expect(typeof opened.onValueChange).toBe("function");
  expect(typeof opened.onDismiss).toBe("function");
  expect([opened.value.getFullYear(), opened.value.getMonth(), opened.value.getDate()]).toEqual([2025, 2, 4]);
});

test("choosing a day sets it as YYYY-MM-DD", async () => {
  await render(<Harness initial="2025-03-04" />);
  await pickDate("Date", "2025-03-10");
  expect(screen.getByText("10 Mar 2025")).toBeTruthy();
});

test("closing the calendar keeps the date", async () => {
  await render(<Harness initial="2025-03-04" />);
  await cancelDate("Date");
  expect(screen.getByText("4 Mar 2025")).toBeTruthy();
});

test("a locked date can't be opened", async () => {
  await render(<Harness initial="2025-03-04" disabled />);
  expect(screen.getByLabelText("Date")).toBeDisabled();
  await fireEvent.press(screen.getByLabelText("Date"));
  expect(picker()).not.toHaveBeenCalled();
});

test("an optional date can be empty, set and cleared", async () => {
  await render(<Harness initial="" optional />);
  expect(screen.getByText("None")).toBeTruthy();
  expect(screen.queryByText("Clear")).toBeNull();
  await pickDate("Date", "2025-06-01");
  expect(screen.getByText("1 Jun 2025")).toBeTruthy();
  await fireEvent.press(screen.getByText("Clear"));
  expect(screen.getByText("None")).toBeTruthy();
});
