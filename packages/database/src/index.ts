import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema.ts";

export * as schema from "./schema.ts";
export * from "./schema.ts";

export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface DbHandle {
  db: Database;
  close: () => Promise<void>;
}

const here = dirname(fileURLToPath(import.meta.url));
/** Source layout: packages/database/drizzle. Bundled API: dist/drizzle (copied at build time). */
export const MIGRATIONS_DIR =
  process.env.PC_MIGRATIONS_DIR ??
  [resolve(here, "../drizzle"), resolve(here, "drizzle")].find((d) => existsSync(join(d, "meta/_journal.json"))) ??
  resolve(here, "../drizzle");

export type DbOptions =
  | { kind: "postgres"; url: string }
  | { kind: "pglite"; dir: string }
  | { kind: "memory" };

/**
 * Opens a database and applies pending migrations.
 * Postgres is the production target; PGlite (embedded Postgres) keeps local development
 * and tests dependency-free while running the same SQL migrations.
 */
export async function openDatabase(opts: DbOptions): Promise<DbHandle> {
  if (opts.kind === "postgres") {
    const { default: pg } = await import("pg");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    const pool = new pg.Pool({ connectionString: opts.url, max: 10 });
    const db = drizzle(pool, { schema });
    await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    return { db: db as unknown as Database, close: () => pool.end() };
  }
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  let client: InstanceType<typeof PGlite>;
  if (opts.kind === "pglite") {
    mkdirSync(opts.dir, { recursive: true });
    client = new PGlite(opts.dir);
  } else {
    client = new PGlite();
  }
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
  return { db: db as unknown as Database, close: () => client.close() };
}
