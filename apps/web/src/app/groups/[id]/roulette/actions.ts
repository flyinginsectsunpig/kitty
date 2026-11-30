"use server";

import type { SpinDto, SpinPreviewDto, SpinWriteDto } from "@kitty/api-client";
import { getLedger, problemCode } from "@/lib/ledger";

/** The chances the ledger would use for this spin right now. */
export async function previewSpin(groupId: string, mode: "equal" | "weighted", memberIds: string[]): Promise<{ preview: SpinPreviewDto } | { error: string }> {
  const ledger = await getLedger();
  const { data, error } = await ledger.GET("/groups/{groupId}/spins/preview", { params: { path: { groupId }, query: { mode, memberIds } } });
  return data ? { preview: data } : { error: problemCode(error) };
}

/** Spins: the ledger picks the winner and records it in the group's activity. `status` says whether to keep the key. */
export async function spin(groupId: string, body: SpinWriteDto, idempotencyKey: string): Promise<{ spin: SpinDto } | { error: string; status: number }> {
  const ledger = await getLedger();
  const { data, error, response } = await ledger.POST("/groups/{groupId}/spins", {
    params: { path: { groupId } },
    body,
    headers: { "Idempotency-Key": idempotencyKey },
  });
  return data ? { spin: data } : { error: problemCode(error), status: response.status };
}
