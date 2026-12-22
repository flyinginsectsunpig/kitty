import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

/** How long the Plans feed waits to hear the phone's "remove animations" setting before treating it as on. */
export const MOTION_WAIT = 1000;

/**
 * Phase 6: whether the Plans feed's and a list's moments are kept still. Null until the phone has said, so a moment waits
 * (the feed) or plays still (a list) rather than start moving and stop; true once it says animations are removed, or if it
 * hasn't said within MOTION_WAIT or can't say (still rather than a flash); kept up to date while the screen is open, a
 * change heard winning over a late first answer.
 * The app's useReduceMotion stays as it is (false until the phone answers) for everything else.
 */
export function usePlanMotion(): boolean | null {
  const [reduce, setReduce] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    let heard = false;
    const unknown = () => live && setReduce((was) => was ?? true);
    const wait = setTimeout(unknown, MOTION_WAIT);
    AccessibilityInfo.isReduceMotionEnabled()
      .then((on) => live && !heard && setReduce(on === true))
      .catch(unknown);
    const changed = AccessibilityInfo.addEventListener("reduceMotionChanged", (on) => {
      heard = true;
      if (live) setReduce(on === true);
    });
    return () => {
      live = false;
      clearTimeout(wait);
      changed.remove();
    };
  }, []);
  return reduce;
}
