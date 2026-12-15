import { loadAnswered, saveAnswered } from "../src/table/keptScan";
import { I2, S } from "./support/table";

test("Keep mine is remembered per bill", async () => {
  await saveAnswered(S, "scan-1");
  expect(await loadAnswered(S)).toBe("scan-1");
  expect(await loadAnswered(I2)).toBeNull();
});
