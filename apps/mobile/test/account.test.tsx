import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import { Linking, Platform, Text } from "react-native";
import { formatMoney as fmt } from "@kitty/money";
import Account from "../src/app/(app)/(tabs)/account";
import Limit from "../src/app/(app)/limit";
import { loadLimit, saveLimit } from "../src/home/limit";
import { fakeLedger, json, type Call } from "./support/fake-ledger";
import { renderApp } from "./support/render-app";

jest.mock("expo-constants", () => {
  const actual = jest.requireActual("expo-constants");
  const expoConfig = { ...actual.default.expoConfig, version: "0.1.9" };
  return { ...actual, __esModule: true, default: Object.create(actual.default, { expoConfig: { value: expoConfig } }) };
});

const routes = { "(app)/(tabs)/account": Account, "(app)/notifications": () => <Text>Notifications page</Text> };

test("shows who is signed in", async () => {
  const { client } = fakeLedger({ "GET /me": () => json(200, { id: "user-me", displayName: "Zee", email: "zee@example.com" }) });
  await renderApp(routes, client, "/account");
  expect(await screen.findByText("Zee")).toBeTruthy();
  expect(screen.getByText("zee@example.com")).toBeTruthy();
});

test("opens notification settings", async () => {
  const { client } = fakeLedger({ "GET /me": () => json(200, { id: "user-me", displayName: "Zee", email: null }) });
  const { app } = await renderApp(routes, client, "/account");
  await fireEvent.press(await screen.findByRole("link", { name: /^Notifications/ }));
  expect(await screen.findByText("Notifications page")).toBeTruthy();
  expect(app.getPathname()).toBe("/notifications");
});

test("signing out works even when your details couldn't load", async () => {
  const { client } = fakeLedger({
    "GET /me": () => {
      throw new TypeError("Network request failed");
    },
  });
  const { store } = await renderApp(routes, client, "/account");
  await fireEvent.press(await screen.findByText("Sign out"));
  await waitFor(() => expect(store.data.has("kitty.tokens")).toBe(false));
});

describe("your settings at a glance", () => {
  const ME = { id: "user-me", displayName: "Zee", email: "zee@example.com" };
  const news = { expensePush: true, expenseEmail: false, paymentPush: true, paymentEmail: false, weeklyPush: true, weeklyEmail: false, reminderPush: true, reminderEmail: false, emailAvailable: true };
  const label = (name: RegExp) => screen.getByRole("link", { name }).props.accessibilityLabel;

  test("each row says how it's set", async () => {
    const { client } = fakeLedger({
      "GET /me": () => json(200, ME),
      "GET /groups": () => json(200, []),
      "GET /me/notifications": () => json(200, news),
    });
    await renderApp(routes, client, "/account");
    await waitFor(() => expect(label(/^Notifications/)).toBe("Notifications, Phone only"));
    await waitFor(() => expect(label(/^Owing limit/)).toBe("Owing limit, Off"));
  });

  test("a value that couldn't load is blank, not Off or Not set", async () => {
    const down = () => {
      throw new TypeError("Network request failed");
    };
    const { client } = fakeLedger({ "GET /me": () => json(200, ME), "GET /groups": down, "GET /me/notifications": down });
    await renderApp(routes, client, "/account");
    await screen.findByText("Zee");
    expect(label(/^Notifications/)).toBe("Notifications");
    expect(screen.queryByText("Not set")).toBeNull();
  });

  test("the limit is blank until it's been read from the phone", async () => {
    const read = jest.mocked(AsyncStorage.getItem);
    const real = read.getMockImplementation()!;
    read.mockImplementation(() => new Promise(() => {}));
    const { client } = fakeLedger({ "GET /me": () => json(200, ME) });
    await renderApp(routes, client, "/account");
    expect((await screen.findByRole("link", { name: /^Owing limit/ })).props.accessibilityLabel).toBe("Owing limit");
    read.mockImplementation(real);
  });
});

describe("the installed version, on Android", () => {
  const realFetch = globalThis.fetch;
  const github = jest.fn<Promise<Response>, [string, RequestInit]>();
  let openURL: jest.SpyInstance;
  let platform: { restore: () => void };

  beforeEach(() => {
    platform = jest.replaceProperty(Platform, "OS", "android");
    openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    github.mockReset();
    globalThis.fetch = github as never;
  });
  afterEach(() => {
    jest.useRealTimers();
    globalThis.fetch = realFetch;
    openURL.mockRestore();
    platform.restore();
  });

  const release = (version: string, over: object = {}) => ({
    tag_name: `mobile-v${version}`, draft: false, prerelease: false, html_url: "https://evil.example/page",
    assets: [{ name: `kitty-mobile-v${version}.apk`, state: "uploaded", browser_download_url: "https://evil.example/kitty.apk" }],
    ...over,
  });
  const button = () => screen.findByRole("button", { name: "Check for updates" });
  async function check() {
    const { client } = fakeLedger({ "GET /me": () => json(200, { id: "user-me", displayName: "Zee", email: null }) });
    await renderApp(routes, client, "/account");
    await fireEvent.press(await button());
  }

  test("is shown, and GitHub isn't asked until the button is tapped", async () => {
    const { client } = fakeLedger({ "GET /me": () => json(200, { id: "user-me", displayName: "Zee", email: null }) });
    await renderApp(routes, client, "/account");
    await button();
    expect(screen.getByText("0.1.9")).toBeTruthy();
    await act(async () => {});
    expect(github).not.toHaveBeenCalled();
  });

  test("a newer one, compared by number, opens its own page on GitHub, and only when tapped", async () => {
    github.mockResolvedValue(json(200, [release("0.1.9"), release("0.1.10"), release("0.1.2")]));
    await check();
    const link = await screen.findByRole("link", { name: "Get Kitty 0.1.10 on GitHub" });
    expect(openURL).not.toHaveBeenCalled();
    await fireEvent.press(link);
    expect(openURL.mock.calls).toEqual([["https://github.com/flyinginsectsunpig/kitty/releases/tag/mobile-v0.1.10"]]);
  });

  test("GitHub is asked once, about this repository, with nothing that says who I am", async () => {
    github.mockResolvedValue(json(200, []));
    await check();
    await screen.findByText("No newer version found.");
    expect(github).toHaveBeenCalledTimes(1);
    const [url, init] = github.mock.calls[0]!;
    expect(url).toBe("https://api.github.com/repos/flyinginsectsunpig/kitty/releases?per_page=100");
    expect(init.credentials).toBe("omit");
    expect(init.headers).toEqual({ Accept: "application/vnd.github+json" });
  });

  test.each([
    ["the same version", release("0.1.9")],
    ["an older one", release("0.1.8")],
    ["a draft", release("0.2.0", { draft: true })],
    ["a pre-release", release("0.2.0", { prerelease: true })],
    ["a pre-release tag", release("0.2.0-rc.1")],
    ["a tag that isn't the app's", release("0.2.0", { tag_name: "v0.2.0" })],
    ["a tag with more after it", release("0.2.0/../../../../evil")],
    ["no APK", release("0.2.0", { assets: [] })],
    ["another version's APK", release("0.2.0", { assets: release("0.1.9").assets })],
    ["an APK still uploading", release("0.2.0", { assets: [{ name: "kitty-mobile-v0.2.0.apk", state: "starter" }] })],
    ["nonsense", null],
  ])("%s isn't offered", async (_, only) => {
    github.mockResolvedValue(json(200, [only]));
    await check();
    expect(await screen.findByText("No newer version found.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /^Get Kitty/ })).toBeNull();
  });

  test.each<[string, () => Promise<Response>]>([
    ["no connection", async () => { throw new TypeError("Network request failed"); }],
    ["GitHub refusing", async () => json(403, { message: "API rate limit exceeded" })],
    ["an answer that isn't a list", async () => json(200, { message: "Moved" })],
    ["an answer that isn't JSON", async () => new Response("<html>", { status: 200 })],
  ])("%s says so, and it can be tried again", async (_, answer) => {
    github.mockImplementationOnce(answer).mockResolvedValue(json(200, [release("0.2.0")]));
    await check();
    expect(await screen.findByText("Couldn't check for updates. Try again later.")).toBeTruthy();
    await fireEvent.press(await button());
    expect(await screen.findByRole("link", { name: "Get Kitty 0.2.0 on GitHub" })).toBeTruthy();
  });

  test("an answer that never comes is given up on after ten seconds", async () => {
    github.mockReturnValue(new Promise(() => {}));
    const { client } = fakeLedger({ "GET /me": () => json(200, { id: "user-me", displayName: "Zee", email: null }) });
    await renderApp(routes, client, "/account");
    const check = await button();
    jest.useFakeTimers();
    await fireEvent.press(check);
    expect(screen.getByText("Checking…").props.accessibilityLiveRegion).toBe("polite");
    expect(screen.getByRole("button", { name: "Check for updates" }).props.accessibilityState).toMatchObject({ disabled: true, busy: true });
    await act(async () => void (await jest.advanceTimersByTimeAsync(10_000)));
    expect(screen.getByText("Couldn't check for updates. Try again later.")).toBeTruthy();
    expect(github.mock.calls[0]![1].signal!.aborted).toBe(true);
  });

  test("a page that won't open says where to go instead", async () => {
    openURL.mockRejectedValue(new Error("no browser"));
    github.mockResolvedValue(json(200, [release("0.2.0")]));
    await check();
    await fireEvent.press(await screen.findByRole("link", { name: "Get Kitty 0.2.0 on GitHub" }));
    expect(await screen.findByText("Couldn't open the page. Go to github.com/flyinginsectsunpig/kitty/releases in your browser.")).toBeTruthy();
  });
});

describe("owing limit", () => {
  const limitRoutes = { ...routes, "(app)/limit": Limit };
  const ledger = () =>
    fakeLedger({
      "GET /me": () => json(200, { id: "user-me", displayName: "Zee", email: null }),
      "GET /groups": () => json(200, [{ id: "g1", name: "Flat", baseCurrency: "ZAR", memberCount: 2, myNet: [] }]),
    }).client;
  const row = () => screen.findByRole("link", { name: /^Owing limit/ });

  test("is off until set", async () => {
    await renderApp(limitRoutes, ledger(), "/account");
    await waitFor(async () => expect((await row()).props.accessibilityLabel).toBe("Owing limit, Off"));
  });

  test("setting R1,000 shows it on the Me tab", async () => {
    await renderApp(limitRoutes, ledger(), "/account");
    await fireEvent.press(await row());
    await fireEvent.changeText(await screen.findByLabelText("Most you want to owe (ZAR)"), "1000");
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    await waitFor(async () => expect((await row()).props.accessibilityLabel).toBe(`Owing limit, ${fmt(100000, "ZAR")}`));
    expect(await loadLimit("test-user")).toEqual({ currency: "ZAR", minor: 100000 });
  });

  test("turning it off clears it", async () => {
    await renderApp(limitRoutes, ledger(), "/limit");
    await fireEvent.changeText(await screen.findByLabelText("Most you want to owe (ZAR)"), "500");
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    await waitFor(async () => expect(await loadLimit("test-user")).not.toBeNull());
    await fireEvent.press(await row());
    await fireEvent.press(await screen.findByRole("button", { name: "Turn off" }));
    await waitFor(async () => expect((await row()).props.accessibilityLabel).toBe("Owing limit, Off"));
    expect(await loadLimit("test-user")).toBeNull();
  });

  test("zero or nonsense isn't saved", async () => {
    await renderApp(limitRoutes, ledger(), "/limit");
    await fireEvent.changeText(await screen.findByLabelText("Most you want to owe (ZAR)"), "0");
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Enter an amount above zero.")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Most you want to owe (ZAR)"), "abc");
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Enter an amount above zero.")).toBeTruthy();
    expect(await loadLimit("test-user")).toBeNull();
  });

  const owing = (netMinor: number) =>
    fakeLedger({
      "GET /groups": () => json(200, [{ id: "g1", name: "Flat", baseCurrency: "ZAR", memberCount: 2, myNet: [{ currency: "ZAR", netMinor: -netMinor }] }]),
    }).client;
  const ring = () => screen.queryByTestId("coin-ring", { includeHiddenElements: true });

  test("the coin shows Home's figure, and follows − and + before anything is saved", async () => {
    await saveLimit("test-user", { currency: "ZAR", minor: 100000 });
    await renderApp(limitRoutes, owing(50000), "/limit");
    expect(await screen.findByText(fmt(50000, "ZAR"))).toBeTruthy();
    expect(await screen.findByText("50% of your limit")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Lower" }));
    expect(screen.getByLabelText("Most you want to owe (ZAR)").props.value).toBe(fmt(90000, "ZAR"));
    expect(screen.getByText("55% of your limit")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Higher" }));
    expect(screen.getByText("54% of your limit")).toBeTruthy(); // R 910,00: smaller steps under R 1 000
    expect(await loadLimit("test-user")).toEqual({ currency: "ZAR", minor: 100000 });
  });

  test("only friends contribute to the limit", async () => {
    await saveLimit("test-user", { currency: "ZAR", minor: 100000 });
    await renderApp(limitRoutes, owing(50000), "/limit");
    expect(await screen.findByText(fmt(50000, "ZAR"))).toBeTruthy();
    expect(screen.queryByLabelText("Count bills too")).toBeNull();
    expect(await screen.findByText("50% of your limit")).toBeTruthy();
  });

  test("a first limit: an empty box to type in, an empty ring, and no − or + yet", async () => {
    await renderApp(limitRoutes, owing(50000), "/limit");
    const box = await screen.findByLabelText("Most you want to owe (ZAR)");
    expect(box.props).toMatchObject({ value: "", autoFocus: true });
    expect(await screen.findByText(fmt(50000, "ZAR"))).toBeTruthy();
    expect(ring()).toBeNull();
    expect(screen.queryByText(/of your limit/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Higher" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull(); // nothing to turn off
    await fireEvent.changeText(box, "1000");
    expect(screen.getByRole("button", { name: "Higher" })).toBeTruthy();
    expect(screen.getByText("50% of your limit")).toBeTruthy();
    expect(ring()).toBeTruthy();
  });


  test("tapping the amount turns it into one to type in", async () => {
    await saveLimit("test-user", { currency: "ZAR", minor: 150000 });
    await renderApp(limitRoutes, owing(50000), "/limit");
    const box = () => screen.getByLabelText("Most you want to owe (ZAR)");
    await waitFor(() => expect(box().props.value).toBe(fmt(150000, "ZAR")));
    await fireEvent(box(), "focus");
    expect(box().props.value).toBe("1500,00");
    await fireEvent(box(), "blur");
    expect(box().props.value).toBe(fmt(150000, "ZAR"));
  });

  /** A ledger whose groups answer only when `release()` is called: a slow connection. */
  function slowLedger() {
    let release = () => {};
    const ready = new Promise<void>((r) => (release = r));
    const client = fakeLedger({
      "GET /me": () => json(200, { id: "user-me", displayName: "Zee", email: null }),
      "GET /groups": async () => {
        await ready;
        return json(200, [{ id: "g1", name: "Trip", baseCurrency: "EUR", memberCount: 2, myNet: [] }]);
      },
    }).client;
    return { client, release: () => release() };
  }

  test("the limit can't be saved until the main currency is known", async () => {
    const { client, release } = slowLedger();
    await renderApp(limitRoutes, client, "/limit");
    const save = await screen.findByRole("button", { name: "Save" });
    expect(save.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    expect(screen.queryByLabelText(/\(ZAR\)/)).toBeNull();
    release();
    expect(await screen.findByLabelText("Most you want to owe (EUR)")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" }).props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
  });

  test("while groups load, the Me row shows the saved limit, not Off", async () => {
    await saveLimit("test-user", { currency: "EUR", minor: 50000 });
    const { client } = slowLedger();
    await renderApp(limitRoutes, client, "/account");
    await waitFor(async () => expect((await row()).props.accessibilityLabel).toBe(`Owing limit, ${fmt(50000, "EUR")}`));
  });

  /** All the Me tab and the limit screen may ask the ledger for: me, my notification settings and my groups. */
  const FRIENDS_ONLY = ["GET /me", "GET /me/notifications", "GET /groups"];
  const strays = (calls: Call[]) => calls.map((c) => `${c.method} ${c.path}`).filter((r) => !FRIENDS_ONLY.includes(r));
  const flat = (id: string, owe: number) => ({ id, name: `Flat ${id}`, baseCurrency: "ZAR", memberCount: 2, myNet: [{ currency: "ZAR", netMinor: -owe }] });

  test("neither the Me tab nor the limit screen asks for personal spending, only my groups", async () => {
    await saveLimit("test-user", { currency: "ZAR", minor: 100000 });
    const { client, calls } = fakeLedger({
      "GET /me": () => json(200, { id: "user-me", displayName: "Zee", email: null }),
      "GET /groups": () => json(200, [flat("g1", 50000)]),
    });
    await renderApp(limitRoutes, client, "/account");
    await waitFor(async () => expect((await row()).props.accessibilityLabel).toBe(`Owing limit, ${fmt(100000, "ZAR")}`));
    await fireEvent.press(await row());
    expect(await screen.findByText("50% of your limit")).toBeTruthy();
    await act(async () => {}); // whatever else either screen was going to ask for has been asked
    expect(calls.some((c) => c.method === "GET" && c.path === "/groups")).toBe(true);
    expect(strays(calls)).toEqual([]);
  });

  test("over the limit between friends: what I owe across every group, by how much, with a full ring", async () => {
    await saveLimit("test-user", { currency: "ZAR", minor: 100000 });
    const { client, calls } = fakeLedger({ "GET /groups": () => json(200, [flat("g1", 60000), flat("g2", 50000)]) });
    await renderApp(limitRoutes, client, "/limit");
    expect(await screen.findByText(fmt(110000, "ZAR"))).toBeTruthy();
    expect(await screen.findByText(`${fmt(10000, "ZAR")} over your limit`)).toBeTruthy();
    expect(screen.queryByText(/% of your limit/)).toBeNull();
    expect(ring()).toBeTruthy();
    expect(screen.queryByLabelText("Count bills too")).toBeNull();
    expect(screen.getByRole("button", { name: "Save" }).props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
    expect(await loadLimit("test-user")).toEqual({ currency: "ZAR", minor: 100000 }); // being over changes nothing that's saved
    expect(strays(calls)).toEqual([]);
  });

  test("a limit kept in another currency is Off once my groups say otherwise, and isn't put in the box", async () => {
    await saveLimit("test-user", { currency: "EUR", minor: 50000 });
    await renderApp(limitRoutes, ledger(), "/account");
    await waitFor(async () => expect((await row()).props.accessibilityLabel).toBe("Owing limit, Off"));
    await fireEvent.press(await row());
    await screen.findByLabelText("Most you want to owe (ZAR)");
    await act(async () => {}); // the saved limit has been read
    expect(screen.getByLabelText("Most you want to owe (ZAR)").props.value).toBe("");
    expect(ring()).toBeNull();
    expect(screen.queryByText(/of your limit/)).toBeNull();
    expect(await loadLimit("test-user")).toEqual({ currency: "EUR", minor: 50000 }); // kept as it was, never converted
  });

  test("with no connection and no copy of my groups, the saved limit shows as it is and nothing is saved in a guessed currency", async () => {
    await saveLimit("test-user", { currency: "EUR", minor: 50000 });
    const { client, calls } = fakeLedger({
      "GET /me": () => json(200, { id: "user-me", displayName: "Zee", email: null }),
      "GET /groups": () => {
        throw new TypeError("Network request failed");
      },
    });
    await renderApp(limitRoutes, client, "/account");
    await waitFor(async () => expect((await row()).props.accessibilityLabel).toBe(`Owing limit, ${fmt(50000, "EUR")}`));
    const before = calls.filter((c) => c.path === "/groups").length;
    await fireEvent.press(await row());
    await waitFor(() => expect(calls.filter((c) => c.path === "/groups").length).toBeGreaterThan(before));
    await act(async () => {}); // the failure has landed
    const save = screen.queryByRole("button", { name: "Save" });
    expect(save === null || save.props.accessibilityState?.disabled === true).toBe(true);
    expect(screen.queryByLabelText(/^Most you want to owe/)).toBeNull();
    expect(await loadLimit("test-user")).toEqual({ currency: "EUR", minor: 50000 });
    expect(strays(calls)).toEqual([]);
  });
});

