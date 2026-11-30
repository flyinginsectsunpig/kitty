import { aiErrorCode, type AskResult, type PlainDraft, type WrappedWords } from "@kitty/core";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useAuth } from "./auth/AuthProvider";
import { config } from "./config";

const WRAPPED_TIMEOUT_MS = 6000;

export type AiResult = { draft: PlainDraft; error?: never } | { draft?: never; error: string };

/**
 * Plain-language entry and Ask Kitty: the ai service reads a sentence, or answers a question, for the signed-in
 * person (it reads the ledger as them).
 */
export type AiClient = {
  parse(text: string, groupId?: string): Promise<AiResult>;
  resolve(parsed: unknown, groupId: string): Promise<AiResult>;
  ask(messages: { role: "person" | "kitty"; text: string }[], groupId?: string): Promise<AskResult>;
  /** An assistant's draft (MCP), opened from its /d/{id} link; "draft_gone" when expired, used or someone else's. */
  draft(id: string): Promise<AiResult>;
  /** After Save or Send: the draft's link stops working. Failing is harmless (it expires in a day). */
  finishDraft(id: string): Promise<void>;
  /** Kitty Wrapped's words for a group and dates (the service reads the facts itself), or an error code. */
  wrapped(groupId: string, from?: string, to?: string): Promise<WrappedWords | { error: string }>;
};

export function makeAiClient(baseUrl: string, getToken: () => Promise<string>, fetchFn: typeof fetch = fetch): AiClient {
  /** timeoutMs: give up (as ai_unavailable) rather than keep the screen waiting. */
  const post = async (path: string, body: unknown, timeoutMs?: number): Promise<{ json: unknown } | { error: string }> => {
    const abort = new AbortController();
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => abort.abort(), timeoutMs);
    try {
      const response = await fetchFn(`${baseUrl.replace(/\/$/, "")}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await getToken()}` },
        body: JSON.stringify(body),
        signal: abort.signal,
      });
      if (!response.ok) return { error: aiErrorCode(response.status) };
      return { json: await response.json() };
    } catch {
      return { error: "ai_unavailable" };
    } finally {
      clearTimeout(timer);
    }
  };
  const call = async (path: string, body: unknown): Promise<AiResult> => {
    const r = await post(path, body);
    return "error" in r ? { error: r.error } : { draft: r.json as PlainDraft };
  };
  const draftUrl = (id: string) => `${baseUrl.replace(/\/$/, "")}/drafts/${encodeURIComponent(id)}`;
  return {
    draft: async (id) => {
      try {
        const response = await fetchFn(draftUrl(id), { headers: { Authorization: `Bearer ${await getToken()}` } });
        if (response.status === 404) return { error: "draft_gone" };
        if (!response.ok) return { error: aiErrorCode(response.status) };
        return { draft: (await response.json()) as PlainDraft };
      } catch {
        return { error: "ai_unavailable" };
      }
    },
    finishDraft: async (id) => {
      try {
        await fetchFn(draftUrl(id), { method: "DELETE", headers: { Authorization: `Bearer ${await getToken()}` } });
      } catch {
        // It expires on its own.
      }
    },
    wrapped: async (groupId, from, to) => {
      // Wrapped never waits long on the AI: Kitty's own lines are always there instead.
      const r = await post("/wrapped", { groupId, from: from ?? null, to: to ?? null }, WRAPPED_TIMEOUT_MS);
      if ("error" in r) return { error: r.error };
      const body = r.json as { title?: unknown; lines?: unknown };
      return typeof body.title === "string" && body.lines && typeof body.lines === "object"
        ? { title: body.title, lines: body.lines as WrappedWords["lines"] }
        : { error: "unexpected" };
    },
    parse: (text, groupId) => call("/parse", { text, groupId: groupId ?? null }),
    resolve: (parsed, groupId) => call("/resolve", { parsed, groupId }),
    ask: async (messages, groupId) => {
      const r = await post("/ask", { messages, groupId: groupId ?? null });
      if ("error" in r) return { error: r.error };
      const body = r.json as { answer?: string; kind?: string };
      if (body.kind === "entry") return { entry: true };
      return typeof body.answer === "string" ? { answer: body.answer } : { error: "unexpected" };
    },
  };
}

const AiContext = createContext<AiClient | null>(null);

/** Tests pass their own client; the app builds one from config and the signed-in session. */
export function AiProvider({ client, children }: { client?: AiClient; children: ReactNode }) {
  const { getAccessToken } = useAuth();
  const value = useMemo(() => client ?? makeAiClient(config.aiUrl, getAccessToken), [client, getAccessToken]);
  return <AiContext.Provider value={value}>{children}</AiContext.Provider>;
}

export function useAi(): AiClient {
  const value = useContext(AiContext);
  if (!value) throw new Error("useAi must be used inside AiProvider.");
  return value;
}
