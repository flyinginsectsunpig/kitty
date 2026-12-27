import { renderRouter, screen, fireEvent } from "expo-router/testing-library";
import { StyleSheet, Text } from "react-native";
import SignIn from "../src/app/sign-in";

const mockAuth = { notice: null as string | null };
jest.mock("../src/auth/AuthProvider", () => ({ useAuth: () => mockAuth }));

const open = (initialUrl = "/sign-in") =>
  renderRouter({ "sign-in": SignIn, "sign-in-email": () => <Text>Sign-in form</Text>, "sign-up": () => <Text>Sign-up form</Text> }, { initialUrl });

beforeEach(() => {
  mockAuth.notice = null;
});

test("signed out: the promise and two buttons (sign in, sign up), on the sky colour", async () => {
  await open();
  expect(screen.getByRole("header", { name: "Split costs, not friendships." })).toBeTruthy();
  expect(screen.getByText("Unlimited expenses, no ads, free forever.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Sign up" })).toBeTruthy();
  expect(screen.getAllByRole("button")).toHaveLength(2);
  expect(screen.getByTestId("icon-cat", { includeHiddenElements: true }).props.accessibilityElementsHidden).toBe(true);
  expect(StyleSheet.flatten(screen.getByTestId("signed-out").props.style).backgroundColor).toBe("#e0f2fe");
});

test("why you were signed out shows above the buttons", async () => {
  mockAuth.notice = "You were signed out.";
  await open();
  expect(screen.getByText("You were signed out.")).toBeTruthy();
});

test("Sign in opens the native email screen, not a browser", async () => {
  const app = await open();
  await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByText("Sign-in form")).toBeTruthy();
  expect(app.getPathname()).toBe("/sign-in-email");
});

test("Sign up opens its own native screen", async () => {
  const app = await open();
  await fireEvent.press(screen.getByRole("button", { name: "Sign up" }));
  expect(await screen.findByText("Sign-up form")).toBeTruthy();
  expect(app.getPathname()).toBe("/sign-up");
});

test("a signed-out QR scan's next link follows through to the email screen", async () => {
  const app = await open("/sign-in?next=%2Ft%2Fs1%3Fg%3Dg1");
  await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByText("Sign-in form");
  expect(app.getSearchParams().next).toBe("/t/s1?g=g1");
});
