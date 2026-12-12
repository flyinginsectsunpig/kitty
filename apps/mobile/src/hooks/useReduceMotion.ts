import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

/** Whether the phone's "remove animations" setting is on, kept up to date while the screen is open. */
export function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((on) => live && setReduce(on))
      .catch(() => {});
    const changed = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce);
    return () => {
      live = false;
      changed.remove();
    };
  }, []);
  return reduce;
}
