import AsyncStorage from "@react-native-async-storage/async-storage";
import { clearLimit, loadCountBills, loadLimit, saveCountBills, saveLimit } from "../src/home/limit";

test("save then load returns the same limit", async () => {
  await saveLimit("user-a", { currency: "ZAR", minor: 100000 });
  expect(await loadLimit("user-a")).toEqual({ currency: "ZAR", minor: 100000 });
});

test("another user key sees no limit", async () => {
  await saveLimit("user-a", { currency: "ZAR", minor: 100000 });
  expect(await loadLimit("user-b")).toBeNull();
});

test("clear removes it", async () => {
  await saveLimit("user-a", { currency: "ZAR", minor: 100000 });
  await clearLimit("user-a");
  expect(await loadLimit("user-a")).toBeNull();
});

test("a corrupt stored value reads as null", async () => {
  await AsyncStorage.setItem("kitty.owingLimit.user-a", "{not json");
  expect(await loadLimit("user-a")).toBeNull();
  await AsyncStorage.setItem("kitty.owingLimit.user-a", JSON.stringify({ currency: "ZAR", minor: "lots" }));
  expect(await loadLimit("user-a")).toBeNull();
});

test("bills count toward the limit by default; turning that off is kept per user", async () => {
  expect(await loadCountBills("user-a")).toBe(true);
  await saveCountBills("user-a", false);
  expect(await loadCountBills("user-a")).toBe(false);
  expect(await loadCountBills("user-b")).toBe(true);
});
