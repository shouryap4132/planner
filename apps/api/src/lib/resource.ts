import { and, asc, eq, isNull, sql, type SQL } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { classes, type Database } from "@pc/database";
import type { SyncEntity } from "@pc/shared-types";
import { idParam, z } from "@pc/validation";
import { recordChange } from "./changes.ts";
import { badRequest, conflict, notFound } from "./errors.ts";
import { parse } from "./validate.ts";

/**
 * Shared shape of every user-owned, synchronized table.
 * Drizzle's generics do not compose well across tables, so columns are accessed dynamically
 * here and every route is covered by integration tests instead.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type OwnedTable = PgTable & Record<string, any>;

export interface ResourceOptions<Row, DTO> {
  prefix: string;
  entity: SyncEntity;
  label: string;
  table: OwnedTable;
  toDTO: (row: Row) => DTO;
  createSchema: z.ZodType;
  patchSchema: z.ZodType;
  /** Extra list filters derived from the query string. */
  listFilters?: (query: Record<string, unknown>, table: OwnedTable) => SQL[];
  orderBy?: (table: OwnedTable) => SQL[];
  /** Derive server-controlled fields (e.g. completedAt) from the incoming values. */
  transform?: (values: Record<string, unknown>, existing: Row | null) => Record<string, unknown>;
}

export function clientIdOf(req: FastifyRequest): string | null {
  const v = req.headers["x-pc-client-id"];
  return typeof v === "string" && /^[\w-]{1,64}$/.test(v) ? v : null;
}

const ISO_FIELDS = new Set(["dueAt", "startsAt", "endsAt"]);
function coerceDates(values: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) {
    out[k] = ISO_FIELDS.has(k) && typeof v === "string" ? new Date(v) : v;
  }
  return out;
}

/** Rejects references to classes that do not exist or belong to another user. */
async function assertOwnedClass(db: Database, userId: string, classId: unknown) {
  if (classId === undefined || classId === null) return;
  const [row] = await db
    .select({ id: classes.id })
    .from(classes)
    .where(and(eq(classes.id, String(classId)), eq(classes.userId, userId), isNull(classes.deletedAt)))
    .limit(1);
  if (!row) throw badRequest("classId does not refer to one of your classes");
}

export function registerResource<Row, DTO>(app: FastifyInstance, db: Database, o: ResourceOptions<Row, DTO>) {
  const t = o.table;
  const owned = (userId: string) => and(eq(t.userId, userId), isNull(t.deletedAt));
  const hasClassId = "classId" in t;

  const findOwned = async (userId: string, id: string) => {
    const [row] = await db
      .select()
      .from(t)
      .where(and(owned(userId), eq(t.id, id)))
      .limit(1);
    return (row as Row | undefined) ?? null;
  };

  app.get(o.prefix, async (req) => {
    const userId = req.auth!.user.id;
    const filters = o.listFilters?.(req.query as Record<string, unknown>, t) ?? [];
    const rows = await db
      .select()
      .from(t)
      .where(and(owned(userId), ...filters))
      .orderBy(...(o.orderBy?.(t) ?? [asc(t.createdAt)]));
    return (rows as Row[]).map(o.toDTO);
  });

  app.get(`${o.prefix}/:id`, async (req) => {
    const { id } = parse(idParam, req.params);
    const row = await findOwned(req.auth!.user.id, id);
    if (!row) throw notFound(o.label);
    return o.toDTO(row);
  });

  app.post(o.prefix, async (req, reply) => {
    const userId = req.auth!.user.id;
    const input = parse(o.createSchema, req.body) as Record<string, unknown>;
    if (typeof input.id === "string") {
      // Client-chosen id: replaying a create whose response was lost must not duplicate it.
      const [existing] = await db.select().from(t).where(eq(t.id, input.id)).limit(1);
      if (existing) {
        const row = existing as Row & { userId: string; deletedAt: Date | null };
        // Never reveal or touch another user's record; ids are random UUIDs, so this is not a real collision.
        if (row.userId !== userId) throw badRequest("id is unavailable");
        if (row.deletedAt) throw notFound(o.label);
        reply.code(200);
        return o.toDTO(row);
      }
    }
    if (hasClassId) await assertOwnedClass(db, userId, input.classId);
    const values = coerceDates(o.transform ? o.transform(input, null) : input);
    const { row, change } = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(t)
        .values({ ...values, userId })
        .returning();
      const change = await recordChange(tx, userId, o.entity, (row as { id: string }).id, "upsert", clientIdOf(req));
      return { row: row as Row, change };
    });
    app.hub.publish(userId, change);
    reply.code(201);
    return o.toDTO(row);
  });

  app.patch(`${o.prefix}/:id`, async (req) => {
    const userId = req.auth!.user.id;
    const { id } = parse(idParam, req.params);
    const { baseVersion, ...patch } = parse(o.patchSchema, req.body) as { baseVersion: number } & Record<
      string,
      unknown
    >;
    if (hasClassId && "classId" in patch) await assertOwnedClass(db, userId, patch.classId);
    const existing = await findOwned(userId, id);
    if (!existing) throw notFound(o.label);
    const values = coerceDates(o.transform ? o.transform(patch, existing) : patch);

    const result = await db.transaction(async (tx) => {
      // Compare-and-swap on version: a stale client can never overwrite a newer edit.
      const [row] = await tx
        .update(t)
        .set({ ...values, version: sql`${t.version} + 1`, updatedAt: new Date() })
        .where(and(owned(userId), eq(t.id, id), eq(t.version, baseVersion)))
        .returning();
      if (!row) return null;
      const change = await recordChange(tx, userId, o.entity, id, "upsert", clientIdOf(req));
      return { row: row as Row, change };
    });
    if (!result) {
      const current = await findOwned(userId, id);
      if (!current) throw notFound(o.label);
      throw conflict(o.toDTO(current));
    }
    app.hub.publish(userId, result.change);
    return o.toDTO(result.row);
  });

  app.delete(`${o.prefix}/:id`, async (req, reply) => {
    const userId = req.auth!.user.id;
    const { id } = parse(idParam, req.params);
    const { baseVersion } = parse(z.object({ baseVersion: z.coerce.number().int().positive() }), req.query);
    const result = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(t)
        .set({ deletedAt: new Date(), version: sql`${t.version} + 1`, updatedAt: new Date() })
        .where(and(owned(userId), eq(t.id, id), eq(t.version, baseVersion)))
        .returning({ id: t.id });
      if (!row) return null;
      return recordChange(tx, userId, o.entity, id, "delete", clientIdOf(req));
    });
    if (!result) {
      const current = await findOwned(userId, id);
      if (!current) throw notFound(o.label);
      throw conflict(o.toDTO(current));
    }
    app.hub.publish(userId, result);
    reply.code(204);
  });
}
