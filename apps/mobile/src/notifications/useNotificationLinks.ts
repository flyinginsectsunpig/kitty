import * as ExpoNotifications from "expo-notifications";
import { useNavigationContainerRef, usePathname, useRouter, type Href } from "expo-router";
import { useCallback, useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import { kittyPush } from "../../modules/kitty-push";

type NotificationsApi = Pick<typeof ExpoNotifications, "addNotificationResponseReceivedListener" | "getLastNotificationResponseAsync">;

/** The app path a notification's kitty:// link opens: only the group list or one group. */
export function linkPath(link: unknown): string | null {
  if (typeof link !== "string" || !link.startsWith("kitty://")) return null;
  const path = "/" + link.slice("kitty://".length);
  return /^\/groups(\/[0-9A-Za-z-]+)?$/.test(path) ? path : null;
}

type Screens = { index?: number; routes: readonly { name: string; state?: Screens }[] };

/** The signed-in screens are on show with a history of their own, so a page can open over them (not while the app starts). */
function canOpenPages(screens: Screens | undefined): boolean {
  for (let at = screens; at; ) {
    const route = at.routes[at.index ?? at.routes.length - 1];
    if (route?.name === "(app)") return route.state !== undefined;
    at = route?.state;
  }
  return false;
}

// A tapped notification is opened once, even when this hook mounts again (say, after signing back in).
const opened = new Set<string>();

/**
 * Opens a tapped notification's page: one tapped while the app runs, or the one that started it. On Android only
 * kitty-push's taps count: it hands over none from an earlier sign-in, while Expo's (an older build's alerts) don't say
 * whose they are. It checks whose a tap is each time it's asked, and keeps it until its page is on show.
 */
export function useNotificationLinks(n: NotificationsApi = ExpoNotifications) {
  const router = useRouter();
  const navigation = useNavigationContainerRef();
  const pathname = usePathname();
  const shown = useRef(pathname);
  shown.current = pathname;
  /** The tap whose page was asked for and isn't on show yet. */
  const opening = useRef<{ id: string; path: string } | null>(null);
  const arrived = useCallback(() => {
    const tap = opening.current;
    if (!tap || shown.current !== tap.path) return;
    opening.current = null;
    kittyPush?.tapOpened(tap.id);
  }, []);
  useEffect(arrived, [arrived, pathname]);
  useEffect(() => {
    if (kittyPush) {
      const push = kittyPush;
      let ready = false;
      let left = false; // the app was left since the last page was asked for: if it never showed, it's asked for again
      const openTapped = () => {
        ready ||= navigation.isReady() && canOpenPages(navigation.getRootState());
        if (!ready) return;
        const tap = push.pendingTap();
        if (!tap || (tap.id === opening.current?.id && !left)) return;
        const path = linkPath(tap.link);
        if (!path) return push.tapOpened(tap.id); // it has no page
        left = false;
        opening.current = { id: tap.id, path };
        router.push(path as Href);
      };
      const tapped = push.addListener("onTap", openTapped);
      const started = navigation.addListener("state", () => {
        if (!ready) openTapped();
        else arrived(); // the same group again, over itself, leaves the pathname as it was
      });
      const foreground = AppState.addEventListener("change", (s) => {
        if (s === "background") left = true;
        if (s === "active") openTapped();
      });
      openTapped();
      return () => {
        tapped.remove();
        started();
        foreground.remove();
      };
    }
    if (Platform.OS === "android") return;
    let live = true;
    const open = (r: ExpoNotifications.NotificationResponse | null) => {
      if (!live || !r || opened.has(r.notification.request.identifier)) return;
      opened.add(r.notification.request.identifier);
      const path = linkPath(r.notification.request.content.data?.link);
      if (path) router.push(path as Href);
    };
    n.getLastNotificationResponseAsync().then(open, () => {});
    const sub = n.addNotificationResponseReceivedListener(open);
    return () => {
      live = false;
      sub.remove();
    };
  }, [n, router, navigation, arrived]);
}
