import { act } from "expo-router/testing-library";
import { Keyboard } from "react-native";

const add = Keyboard.addListener.bind(Keyboard); // the real one, however many tests in a file fake it

/** Stands in for the phone's keyboard: `up(y)` says it now starts at `y`, `down()` that it's gone. Call before rendering. */
export function fakeKeyboard() {
  const listeners: [string, (e: unknown) => void][] = [];
  jest.spyOn(Keyboard, "addListener").mockImplementation((event, listener) => (listeners.push([event, listener as (e: unknown) => void]), add(event, listener)));
  const tell = (event: string, e: unknown) => act(async () => listeners.filter(([name]) => name === event).forEach(([, listener]) => listener(e)));
  return { up: (screenY: number) => tell("keyboardDidShow", { endCoordinates: { screenY } }), down: () => tell("keyboardDidHide", {}) };
}
