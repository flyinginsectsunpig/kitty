import { useRouter } from "expo-router";
import { useGroup } from "./GroupContext";

/** Leaves a form without saving: back to where it was opened from or, opened from a link, to the group. */
export function useCloseForm(): () => void {
  const router = useRouter();
  const { group } = useGroup();
  return () => (router.canGoBack() ? router.back() : router.replace(`/groups/${group.id}`));
}
