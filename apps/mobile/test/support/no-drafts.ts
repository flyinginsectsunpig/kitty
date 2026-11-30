import type { AiClient } from "../../src/ai";

/** For fake ai clients in tests that don't open assistants' drafts or Kitty Wrapped. */
export const noDrafts: Pick<AiClient, "draft" | "finishDraft" | "wrapped"> = {
  draft: async () => ({ error: "draft_gone" }),
  finishDraft: async () => undefined,
  wrapped: async () => ({ error: "ai_unavailable" }),
};
