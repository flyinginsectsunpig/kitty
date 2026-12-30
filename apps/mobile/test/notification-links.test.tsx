import { act, renderHook } from "@testing-library/react-native";
import * as Notifications from "expo-notifications";
import { AppState, Platform } from "react-native";
import { linkPath, useNotificationLinks } from "../src/notifications/useNotificationLinks";

const mockRouter = { push: jest.fn() };
const mockNavigation = { isReady: () => true, getRootState: jest.fn(), addListener: jest.fn((_event: string, _hear: () => void) => () => {}) };
let mockPathname: string;
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useNavigationContainerRef: () => mockNavigation, usePathname: () => mockPathname }));
/** The app as it starts: on the start page, then the signed-in part before its screens exist, then on Home. */
const START = { index: 0, routes: [{ name: "index" }] };
const MOUNTING = { index: 0, routes: [{ name: "(app)" }] };
const HOME = { index: 0, routes: [{ name: "(app)", state: { index: 0, routes: [{ name: "(tabs)" }] } }] };

type Tap = { id: string; link: string };
type Push = { pendingTap: jest.Mock<Tap | null, []>; tapOpened: jest.Mock<void, [string]>; addListener: jest.Mock };
jest.mock("../modules/kitty-push", () => ({ kittyPush: null }));
const native = jest.requireMock<{ kittyPush: Push | null }>("../modules/kitty-push");

const n = jest.mocked(Notifications);
const response = (identifier: string, link: string) => ({ notification: { request: { identifier, content: { data: { link } } } } }) as any;

beforeEach(() => {
  jest.clearAllMocks();
  mockNavigation.getRootState.mockReturnValue(HOME);
  mockPathname = "/home";
  native.kittyPush = null;
});
afterEach(() => jest.restoreAllMocks());

describe("with kitty-push (Android)", () => {
  let push: Push;
  /** What kitty-push holds: a tap stays until it's said to be opened (KittyTapInbox.kt). */
  let tap: Tap | null;
  const remove = jest.fn();
  beforeEach(() => {
    tap = null;
    push = {
      pendingTap: jest.fn(() => tap),
      tapOpened: jest.fn((id) => {
        if (tap?.id === id) tap = null;
      }),
      addListener: jest.fn(() => ({ remove })),
    };
    native.kittyPush = push;
  });
  const tapOn = (id: string, link = `kitty://groups/${id}`) => void (tap = { id: `alert-${id}`, link });
  const appIs = (state: "active" | "background") =>
    act(async () => (AppState.addEventListener as jest.Mock).mock.calls.at(-1)![1](state));

  test("the alert that started the app opens its group, and is only done with once that's on show", async () => {
    tapOn("g1");
    const { rerender } = await renderHook(() => useNotificationLinks());
    expect(mockRouter.push.mock.calls).toEqual([["/groups/g1"]]);
    mockPathname = "/groups/g2"; // another page on the way
    await rerender({});
    expect(push.tapOpened).not.toHaveBeenCalled();
    mockPathname = "/groups/g1";
    await rerender({});
    expect(push.tapOpened.mock.calls).toEqual([["alert-g1"]]);
    mockPathname = "/home";
    await rerender({});
    await appIs("background");
    await appIs("active");
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
    expect(push.tapOpened).toHaveBeenCalledTimes(1);
  });

  test("a page that never showed is asked for again when they come back to the app, not each time Android says it's in front", async () => {
    tapOn("g1");
    await renderHook(() => useNotificationLinks());
    await appIs("active");
    await act(async () => push.addListener.mock.calls[0]![1]());
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
    await appIs("background");
    await appIs("active");
    await appIs("active");
    expect(mockRouter.push.mock.calls).toEqual([["/groups/g1"], ["/groups/g1"]]);
    expect(push.tapOpened).not.toHaveBeenCalled();
  });

  test("a tap for the group already on show is done with once the page has opened again", async () => {
    mockPathname = "/groups/g1";
    await renderHook(() => useNotificationLinks());
    tapOn("g1");
    await act(async () => push.addListener.mock.calls[0]![1]());
    expect(push.tapOpened).not.toHaveBeenCalled();
    await act(async () => mockNavigation.addListener.mock.calls[0]![1]());
    expect(push.tapOpened.mock.calls).toEqual([["alert-g1"]]);
  });

  test("a second tap before the first one's page shows is the one that counts", async () => {
    const { rerender } = await renderHook(() => useNotificationLinks());
    const onTap = push.addListener.mock.calls[0]![1];
    tapOn("g1");
    await act(async () => onTap());
    tapOn("g2");
    await act(async () => onTap());
    mockPathname = "/groups/g2";
    await rerender({});
    expect(mockRouter.push.mock.calls).toEqual([["/groups/g1"], ["/groups/g2"]]);
    expect(push.tapOpened.mock.calls).toEqual([["alert-g2"]]);
  });

  test("a tap stays with kitty-push until the signed-in screens can open it, then opens once", async () => {
    tapOn("g1");
    mockNavigation.getRootState.mockReturnValue(START);
    await renderHook(() => useNotificationLinks());
    const [event, moved] = mockNavigation.addListener.mock.calls[0]!;
    expect(event).toBe("state");
    mockNavigation.getRootState.mockReturnValue(MOUNTING);
    await act(async () => moved());
    await act(async () => push.addListener.mock.calls[0]![1]());
    expect(push.pendingTap).not.toHaveBeenCalled();

    mockNavigation.getRootState.mockReturnValue(HOME);
    await act(async () => moved());
    await act(async () => moved());
    expect(mockRouter.push.mock.calls).toEqual([["/groups/g1"]]);
    expect(push.pendingTap).toHaveBeenCalledTimes(1); // not on every page they open
  });

  test("a session that ends before the screens are there takes no tap", async () => {
    mockNavigation.getRootState.mockReturnValue(START);
    const stop = jest.fn();
    mockNavigation.addListener.mockReturnValueOnce(stop);
    const { unmount } = await renderHook(() => useNotificationLinks());
    await unmount();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(push.pendingTap).not.toHaveBeenCalled();
  });

  test("a tap no event told of opens once the app is in front", async () => {
    await renderHook(() => useNotificationLinks());
    expect(mockRouter.push).not.toHaveBeenCalled();
    tapOn("g1");
    await appIs("background");
    expect(mockRouter.push).not.toHaveBeenCalled();
    await appIs("active");
    await appIs("active");
    expect(mockRouter.push.mock.calls).toEqual([["/groups/g1"]]);
  });

  test("one tapped while the app runs opens its group, until the session's screens are gone", async () => {
    const { unmount } = await renderHook(() => useNotificationLinks());
    expect(mockRouter.push).not.toHaveBeenCalled();
    tapOn("g2");
    await act(async () => push.addListener.mock.calls[0]![1]());
    expect(mockRouter.push.mock.calls).toEqual([["/groups/g2"]]);
    await unmount();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  test("a tap kitty-push won't hand over (an earlier sign-in's) opens nothing, and neither does a link outside the groups", async () => {
    await renderHook(() => useNotificationLinks());
    expect(push.pendingTap).toHaveBeenCalledTimes(1);
    expect(push.tapOpened).not.toHaveBeenCalled();
    tapOn("g1", "kitty://account");
    await act(async () => push.addListener.mock.calls[0]![1]());
    expect(push.tapOpened.mock.calls).toEqual([["alert-g1"]]); // it has no page, so it isn't kept
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  test("Expo's own last response, which could be anyone's, is never asked for", async () => {
    await renderHook(() => useNotificationLinks());
    expect(n.getLastNotificationResponseAsync).not.toHaveBeenCalled();
    expect(n.addNotificationResponseReceivedListener).not.toHaveBeenCalled();
  });
});

test("an Android build without kitty-push opens no taps at all", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  await renderHook(() => useNotificationLinks());
  expect(n.getLastNotificationResponseAsync).not.toHaveBeenCalled();
  expect(n.addNotificationResponseReceivedListener).not.toHaveBeenCalled();
});

test("on iOS Expo's responses still open their group, once each", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  n.getLastNotificationResponseAsync.mockResolvedValueOnce(response("ios-1", "kitty://groups/g1"));
  await renderHook(() => useNotificationLinks());
  await act(async () => {});
  const listener = n.addNotificationResponseReceivedListener.mock.calls[0]![0];
  await act(async () => listener(response("ios-1", "kitty://groups/g1")));
  await act(async () => listener(response("ios-2", "kitty://groups")));
  expect(mockRouter.push.mock.calls).toEqual([["/groups/g1"], ["/groups"]]);
});

test("only the group list and single groups can be linked to", () => {
  expect(linkPath("kitty://groups")).toBe("/groups");
  expect(linkPath("kitty://groups/3f2a-b")).toBe("/groups/3f2a-b");
  for (const link of [null, undefined, 7, "https://groups/g1", "kitty://groups/g1/settings", "kitty://sign-in"]) expect(linkPath(link)).toBeNull();
});
