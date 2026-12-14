import { fonts } from "../theme";

/** The screens that draw their own coloured top (GroupPage), in place of the plain header. */
const TABS = new Set(["index", "settle", "members", "activity"]);

/** The forms (FormPage), Who pays? and a bill at the table, which draw theirs too but slide in as usual. */
const OWN_TOP = new Set(["roulette", "expenses/new", "expenses/[expenseId]", "recurring/[scheduleId]", "table/new", "table/[sessionId]"]);

/** The header and transition for a screen inside a group. The tabs swap in place: no slide, so the top stays put. */
export function groupScreenOptions(routeName: string, groupName: string): { title: string; headerTitleStyle: { fontFamily: string }; headerShown?: false; animation?: "none" } {
  const plain = { title: groupName, headerTitleStyle: { fontFamily: fonts.bold } };
  if (OWN_TOP.has(routeName)) return { ...plain, headerShown: false };
  return TABS.has(routeName) ? { ...plain, headerShown: false, animation: "none" } : plain;
}
