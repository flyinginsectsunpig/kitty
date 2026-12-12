import { useEffect, useState } from "react";
import { Keyboard, type LayoutChangeEvent } from "react-native";

/**
 * How much of a view that fills the window the keyboard covers, whether or not Android shrinks the window for it. Give
 * the view the returned `onLayout`.
 */
export function useKeyboardCover(): { covered: number; onLayout: (e: LayoutChangeEvent) => void } {
  const [height, setHeight] = useState(0);
  const [top, setTop] = useState(Infinity);
  useEffect(() => {
    const shown = Keyboard.addListener("keyboardDidShow", (e) => setTop(e.endCoordinates.screenY));
    const hidden = Keyboard.addListener("keyboardDidHide", () => setTop(Infinity));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return { covered: Math.max(0, height - top), onLayout: (e) => setHeight(e.nativeEvent.layout.height) };
}
