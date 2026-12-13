import { useRouter, type Href } from "expo-router";
import { useCallback } from "react";

/** Back to where this screen was opened from, or to `fallback` when it was opened from a link and nothing is behind it. */
export function useGoBack(fallback: Href): () => void {
  const router = useRouter();
  return useCallback(() => (router.canGoBack() ? router.back() : router.replace(fallback)), [router, fallback]);
}
