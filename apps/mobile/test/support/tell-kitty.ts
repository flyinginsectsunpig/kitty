import { fireEvent, screen } from "expo-router/testing-library";

export const SENTENCE = "Add an expense or a reminder in a sentence";

/** On a group's page the typing box is behind the bottom bar: press it to raise the Tell Kitty panel. */
export async function openTellKitty(): Promise<void> {
  await fireEvent.press(await screen.findByRole("button", { name: "Tell Kitty" }));
}
