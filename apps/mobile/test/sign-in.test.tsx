import { fireEvent, renderRouter, screen, within } from "expo-router/testing-library";
import { StyleSheet, Text } from "react-native";
import SignIn from "../src/app/sign-in";

const mockAuth = { signIn: jest.fn<Promise<unknown>, []>(), notice: null as string | null };
jest.mock("../src/auth/AuthProvider", () => ({ useAuth: () => mockAuth }));

const open = () => renderRouter({ "sign-in": SignIn, home: () => <Text>Home page</Text> }, { initialUrl: "/sign-in" });
const order = () => screen.getAllByText(/./).map((t) => t.props.children);

beforeEach(() => {
  mockAuth.notice = null;
  mockAuth.signIn.mockReset();
});

test("signed out: the promise and one button, on the sky colour", async () => {
  await open();
  expect(screen.getByRole("header", { name: "Split costs, not friendships." })).toBeTruthy();
  expect(screen.getByText("Unlimited expenses, no ads, free forever.")).toBeTruthy();
  expect(screen.getByText("New here? You can create an account on the next screen.")).toBeTruthy();
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(within(screen.getByTestId("icon-cat", { includeHiddenElements: true })).getByText("R", { includeHiddenElements: true })).toBeTruthy(); // the cat from the app's icon
  expect(StyleSheet.flatten(screen.getByTestId("signed-out").props.style).backgroundColor).toBe("#e0f2fe");
});

test("what went wrong, and why you were signed out, are above the button", async () => {
  mockAuth.notice = "You were signed out.";
  mockAuth.signIn.mockRejectedValue(new Error("offline"));
  await open();
  await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByText(/^Couldn't reach Kitty/);
  const words = order();
  const at = (start: string) => words.findIndex((w) => typeof w === "string" && w.startsWith(start));
  expect(at("You were")).toBeGreaterThan(-1);
  expect(at("You were")).toBeLessThan(at("Sign in"));
  expect(at("Couldn't reach")).toBeLessThan(at("Sign in"));
});

test("signing in goes Home", async () => {
  mockAuth.signIn.mockResolvedValue({});
  const app = await open();
  await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByText("Home page")).toBeTruthy();
  expect(app.getPathname()).toBe("/home");
});
