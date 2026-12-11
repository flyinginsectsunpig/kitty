import { act, renderHook } from "@testing-library/react-native";
import { usePullToRefresh } from "../src/hooks/usePullToRefresh";

test("the spinner shows only while a pull's refresh runs", async () => {
  let finish = () => {};
  const refresh = jest.fn(() => new Promise<void>((r) => (finish = r)));
  const { result } = await renderHook(() => usePullToRefresh(refresh));
  expect(result.current.refreshing).toBe(false);
  await act(async () => result.current.onRefresh());
  expect(result.current.refreshing).toBe(true);
  await act(async () => finish());
  expect(result.current.refreshing).toBe(false);
});

test("a failed refresh still stops the spinner", async () => {
  const { result } = await renderHook(() => usePullToRefresh(() => Promise.reject(new Error("offline"))));
  await act(async () => result.current.onRefresh());
  expect(result.current.refreshing).toBe(false);
});
