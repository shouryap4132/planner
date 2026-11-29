import { and, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { userPreferences, type Database } from "@pc/database";
import type { PreferencesDTO, ThemePreference } from "@pc/shared-types";
import { preferencesPatch } from "@pc/validation";
import { recordChange } from "../lib/changes.ts";
import { conflict } from "../lib/errors.ts";
import { clientIdOf } from "../lib/resource.ts";
import { parse } from "../lib/validate.ts";

const toDTO = (r: typeof userPreferences.$inferSelect): PreferencesDTO => ({
  theme: r.theme as ThemePreference,
  timezone: r.timezone,
  weekStartsOn: r.weekStartsOn === 1 ? 1 : 0,
  version: r.version,
  updatedAt: r.updatedAt.toISOString(),
});

export function registerPreferenceRoutes(app: FastifyInstance, db: Database) {
  const load = async (userId: string) => {
    const [row] = await db.select().from(userPreferences).where(eq(userPreferences.userId, userId));
    if (row) return row;
    const [created] = await db.insert(userPreferences).values({ userId }).onConflictDoNothing().returning();
    return created ?? (await db.select().from(userPreferences).where(eq(userPreferences.userId, userId)))[0]!;
  };

  app.get("/v1/preferences", async (req) => toDTO(await load(req.auth!.user.id)));

  app.patch("/v1/preferences", async (req) => {
    const userId = req.auth!.user.id;
    const { baseVersion, ...patch } = parse(preferencesPatch, req.body);
    const current = await load(userId);
    // Preferences are low-stakes: without baseVersion the last write wins.
    const expected = baseVersion ?? current.version;
    const result = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(userPreferences)
        .set({ ...patch, version: sql`${userPreferences.version} + 1`, updatedAt: new Date() })
        .where(and(eq(userPreferences.userId, userId), eq(userPreferences.version, expected)))
        .returning();
      if (!row) return null;
      const change = await recordChange(tx, userId, "preferences", userId, "upsert", clientIdOf(req));
      return { row, change };
    });
    if (!result) throw conflict(toDTO(await load(userId)));
    app.hub.publish(userId, result.change);
    return toDTO(result.row);
  });
}
