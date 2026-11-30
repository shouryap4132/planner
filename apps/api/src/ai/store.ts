import { and, eq, isNull, sql } from "drizzle-orm";
import {
  assignments,
  calendarEvents,
  classes,
  notes,
  recordHistory,
  sourceRefs,
  type Database,
} from "@pc/database";
import type { ChangeDTO, SourceKind, SyncEntity } from "@pc/shared-types";
import { recordChange } from "../lib/changes.ts";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Assignment = typeof assignments.$inferSelect;
type Event = typeof calendarEvents.$inferSelect;
type Note = typeof notes.$inferSelect;
type Klass = typeof classes.$inferSelect;

export interface Provenance {
  sourceKind: SourceKind;
  reason?: string | null;
  /** Verbatim source text supporting the change. */
  evidence?: string | null;
}

export class WriteConflictError extends Error {}

/** Fields whose changes are kept in record_history. */
const TRACKED: Record<string, string[]> = {
  assignment: ["dueAt", "title", "status", "classId", "dueCertainty", "kind"],
  event: ["startsAt", "endsAt", "title"],
};

const plain = (v: unknown) => (v instanceof Date ? v.toISOString() : (v ?? null));

/**
 * Writes made by the AI engine. Every write goes through the same versioning, change feed and
 * realtime fan-out as user edits, so AI changes sync to every device like any other change.
 */
export class Store {
  constructor(
    readonly db: Database,
    private publish: (userId: string, change: ChangeDTO) => void,
  ) {}

  private async write<T>(userId: string, entity: SyncEntity, fn: (tx: Tx) => Promise<{ row: T & { id: string }; op: "upsert" | "delete" }>) {
    const { row, change } = await this.db.transaction(async (tx) => {
      const { row, op } = await fn(tx);
      const change = await recordChange(tx, userId, entity, row.id, op, "ai");
      return { row, change };
    });
    this.publish(userId, change);
    return row;
  }

  private async history(tx: Tx, userId: string, entity: string, before: Record<string, unknown>, after: Record<string, unknown>, p: Provenance) {
    const rows = (TRACKED[entity] ?? [])
      .filter((f) => f in after && JSON.stringify(plain(before[f])) !== JSON.stringify(plain(after[f])))
      .map((field) => ({
        userId,
        entity,
        entityId: before.id as string,
        field,
        oldValue: plain(before[field]),
        newValue: plain(after[field]),
        sourceKind: p.sourceKind,
        reason: p.reason ?? null,
        evidence: p.evidence ?? null,
      }));
    if (rows.length) await tx.insert(recordHistory).values(rows);
  }

  // ── Reads ────────────────────────────────────────────────────────────────

  async assignment(userId: string, id: string) {
    const [r] = await this.db.select().from(assignments).where(and(eq(assignments.id, id), eq(assignments.userId, userId), isNull(assignments.deletedAt)));
    return r ?? null;
  }
  async event(userId: string, id: string) {
    const [r] = await this.db.select().from(calendarEvents).where(and(eq(calendarEvents.id, id), eq(calendarEvents.userId, userId), isNull(calendarEvents.deletedAt)));
    return r ?? null;
  }
  async classes(userId: string) {
    return this.db.select().from(classes).where(and(eq(classes.userId, userId), isNull(classes.deletedAt)));
  }
  async ownsClass(userId: string, classId: string | null | undefined) {
    if (!classId) return true;
    const [r] = await this.db.select({ id: classes.id }).from(classes).where(and(eq(classes.id, classId), eq(classes.userId, userId), isNull(classes.deletedAt)));
    return !!r;
  }

  // ── Writes ───────────────────────────────────────────────────────────────

  async createClass(userId: string, values: Partial<Klass> & { name: string }) {
    return this.write(userId, "class", async (tx) => {
      const [row] = await tx.insert(classes).values({ ...values, userId }).returning();
      return { row: row!, op: "upsert" };
    });
  }

  async createAssignment(userId: string, values: Partial<Assignment> & { title: string }, p: Provenance) {
    return this.write(userId, "assignment", async (tx) => {
      const [row] = await tx
        .insert(assignments)
        .values({ ...values, userId, source: values.source ?? p.sourceKind })
        .returning();
      return { row: row!, op: "upsert" };
    });
  }

  /** Version-checked update; `expectedVersion` defaults to the version read inside the transaction. */
  async updateAssignment(userId: string, id: string, patch: Partial<Assignment>, p: Provenance, expectedVersion?: number) {
    return this.write(userId, "assignment", async (tx) => {
      const [before] = await tx.select().from(assignments).where(and(eq(assignments.id, id), eq(assignments.userId, userId), isNull(assignments.deletedAt)));
      if (!before) throw new WriteConflictError("Assignment not found");
      const values: Partial<Assignment> = { ...patch };
      if ("status" in patch) values.completedAt = patch.status === "done" ? new Date() : null;
      const [row] = await tx
        .update(assignments)
        .set({ ...values, version: sql`${assignments.version} + 1`, updatedAt: new Date() })
        .where(and(eq(assignments.id, id), eq(assignments.version, expectedVersion ?? before.version)))
        .returning();
      if (!row) throw new WriteConflictError("The assignment changed meanwhile");
      await this.history(tx, userId, "assignment", before, values, p);
      return { row, op: "upsert" };
    });
  }

  async createEvent(userId: string, values: Partial<Event> & { title: string; startsAt: Date; endsAt: Date }, p: Provenance) {
    return this.write(userId, "event", async (tx) => {
      const [row] = await tx
        .insert(calendarEvents)
        .values({ ...values, userId, source: values.source ?? p.sourceKind })
        .returning();
      return { row: row!, op: "upsert" };
    });
  }

  async updateEvent(userId: string, id: string, patch: Partial<Event>, p: Provenance) {
    return this.write(userId, "event", async (tx) => {
      const [before] = await tx.select().from(calendarEvents).where(and(eq(calendarEvents.id, id), eq(calendarEvents.userId, userId), isNull(calendarEvents.deletedAt)));
      if (!before) throw new WriteConflictError("Event not found");
      const [row] = await tx
        .update(calendarEvents)
        .set({ ...patch, version: sql`${calendarEvents.version} + 1`, updatedAt: new Date() })
        .where(and(eq(calendarEvents.id, id), eq(calendarEvents.version, before.version)))
        .returning();
      if (!row) throw new WriteConflictError("The event changed meanwhile");
      await this.history(tx, userId, "event", before, patch, p);
      return { row, op: "upsert" };
    });
  }

  /** Soft delete (recoverable), only ever called after explicit user approval. */
  async deleteEvent(userId: string, id: string, p: Provenance) {
    return this.write(userId, "event", async (tx) => {
      const [row] = await tx
        .update(calendarEvents)
        .set({ deletedAt: new Date(), version: sql`${calendarEvents.version} + 1`, updatedAt: new Date() })
        .where(and(eq(calendarEvents.id, id), eq(calendarEvents.userId, userId), isNull(calendarEvents.deletedAt)))
        .returning();
      if (!row) throw new WriteConflictError("Event not found");
      await tx.insert(recordHistory).values({ userId, entity: "event", entityId: id, field: "deleted", oldValue: row.title, newValue: true, sourceKind: p.sourceKind, reason: p.reason ?? null });
      return { row, op: "delete" };
    });
  }

  async createNote(userId: string, values: Partial<Note> & { title: string }) {
    return this.write(userId, "note", async (tx) => {
      const [row] = await tx.insert(notes).values({ ...values, userId }).returning();
      return { row: row!, op: "upsert" };
    });
  }

  async updateNote(userId: string, id: string, patch: Partial<Note>) {
    return this.write(userId, "note", async (tx) => {
      const [row] = await tx
        .update(notes)
        .set({ ...patch, version: sql`${notes.version} + 1`, updatedAt: new Date() })
        .where(and(eq(notes.id, id), eq(notes.userId, userId), isNull(notes.deletedAt)))
        .returning();
      if (!row) throw new WriteConflictError("Note not found");
      return { row, op: "upsert" };
    });
  }

  /** Records that a canonical record was seen in a source; idempotent per (source, external id, entity). */
  async linkSource(
    userId: string,
    ref: { sourceKind: SourceKind; sourceId?: string | null; externalId: string; entity: string; entityId: string; snapshot: unknown },
  ) {
    await this.db
      .insert(sourceRefs)
      .values({
        userId,
        sourceKind: ref.sourceKind,
        sourceId: ref.sourceId ?? null,
        externalId: ref.externalId,
        entity: ref.entity,
        entityId: ref.entityId,
        rawSnapshot: ref.snapshot,
      })
      .onConflictDoUpdate({
        target: [sourceRefs.userId, sourceRefs.sourceKind, sourceRefs.externalId, sourceRefs.entity],
        set: { entityId: ref.entityId, rawSnapshot: ref.snapshot, updatedAt: new Date() },
      });
  }
}
