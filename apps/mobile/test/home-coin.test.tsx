import { fireEvent, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo } from "react-native";
import { Coin } from "../src/home/Coin";
import type { CoinTotals } from "../src/home/totals";

const totals = (t: Partial<CoinTotals>): CoinTotals => ({ main: "ZAR", owe: 0, owed: 0, oweExtras: [], owedExtras: [], owedGroups: 0, groupCount: 2, ...t });

beforeEach(() => jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true));
afterEach(() => jest.restoreAllMocks());

test("when the totals change, the coin goes back to the side it should open on", async () => {
  const { rerender } = await render(<Coin totals={totals({ owe: 36700, owed: 52000, owedGroups: 1 })} limit={null} />);
  await fireEvent.press(screen.getByRole("button", { name: /^You owe/ }));
  expect(await screen.findByText("You're owed")).toBeTruthy();
  await rerender(<Coin totals={totals({ owe: 0, owed: 52000, owedGroups: 1 })} limit={null} />); // I paid what I owed
  expect(await screen.findByText("You're owed")).toBeTruthy();
  expect(screen.queryByText("You owe")).toBeNull();
});

test("a flip is announced to screen readers", async () => {
  const announce = jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation(() => {});
  await render(<Coin totals={totals({ owe: 36700, owed: 52000, owedGroups: 1 })} limit={null} />);
  await fireEvent.press(screen.getByRole("button", { name: /^You owe/ }));
  await screen.findByText("You're owed");
  expect(announce).toHaveBeenCalledWith(expect.stringMatching(/^You're owed R/));
});
