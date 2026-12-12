import { useEffect, useState } from "react";
import { Keyboard } from "react-native";

/** Where the keyboard starts, from the top of the window; Infinity when it's down. */
export function useKeyboardTop(): number {
  const [top, setTop] = useState(Infinity);
  useEffect(() => {
    const shown = Keyboard.addListener("keyboardDidShow", (e) => setTop(e.endCoordinates.screenY));
    const hidden = Keyboard.addListener("keyboardDidHide", () => setTop(Infinity));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return top;
}
