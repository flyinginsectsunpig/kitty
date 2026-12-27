import { render, screen } from "@testing-library/react-native";
import { IconCat } from "../src/mascot/IconCat";

test.each([["ZAR", "R"], ["USD", "$"], ["EUR", "€"]])("Kitty hugs the %s symbol", async (currency, symbol) => {
  await render(<IconCat width={76} currency={currency} />);
  expect(JSON.stringify(screen.toJSON())).toContain(JSON.stringify(symbol));
});

test.each([undefined, "ZAR/USD", "XXX"])("Kitty keeps the paw for %s", async (currency) => {
  await render(<IconCat width={76} currency={currency} />);
  expect(screen.queryByTestId("coin-mark", { includeHiddenElements: true })).toBeNull();
});
