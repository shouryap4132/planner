import { changeLog, type Database } from "@pc/database";
import type { ChangeDTO, SyncEntity } from "@pc/shared-types";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Appends to the per-user change feed. Call inside the same transaction as the write. */
export async function recordChange(
  tx: Tx | Database,
  userId: string,
  entity: SyncEntity,
  entityId: string,
  op: "upsert" | "delete",
  originClientId: string | null,
): Promise<ChangeDTO> {
  const [row] = await tx
    .insert(changeLog)
    .values({ userId, entity, entityId, op, originClientId })
    .returning();
  if (!row) throw new Error("Failed to record change");
  return {
    seq: row.seq,
    entity,
    entityId,
    op,
    originClientId: row.originClientId,
    at: row.at.toISOString(),
  };
}
