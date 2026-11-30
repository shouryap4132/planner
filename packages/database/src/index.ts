import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema.ts";
import { SUPABASE_ROOT_CA_2021 } from "./supabase-ca.ts";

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
  | {
      kind: "postgres";
      url: string;
      /** "verify" checks the certificate (against `ca` if given); "require" encrypts only; "disable" is local-only. */
      ssl?: "verify" | "require" | "disable";
      ca?: string;
      poolMax?: number;
    }
  | { kind: "pglite"; dir: string }
  | { kind: "memory" };

/**
 * Builds node-postgres TLS options. sslmode/sslrootcert in the URL are removed so they cannot
 * silently override (or weaken) the explicit setting.
 */
export function postgresConnection(opts: Extract<DbOptions, { kind: "postgres" }>) {
  const url = new URL(opts.url);
  for (const p of ["sslmode", "sslrootcert", "sslcert", "sslkey", "ssl"]) url.searchParams.delete(p);
  const mode = opts.ssl ?? "verify";
  const ca = opts.ca || defaultCaFor(url.hostname);
  const ssl =
    mode === "disable"
      ? false
      : mode === "require"
        ? { rejectUnauthorized: false }
        : { rejectUnauthorized: true, ...(ca ? { ca } : {}) };
  return { connectionString: url.toString(), ssl, max: opts.poolMax ?? 5 };
}

/** Built-in CA for providers that sign with a private CA, so verification works without extra setup. */
export function defaultCaFor(hostname: string): string | undefined {
  return /(^|\.)supabase\.(com|co)$/i.test(hostname) ? SUPABASE_ROOT_CA_2021 : undefined;
}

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
    const pool = new pg.Pool({ ...postgresConnection(opts), idleTimeoutMillis: 30_000, connectionTimeoutMillis: 15_000 });
    // A dropped idle connection (pooler restart, network blip) must not crash the process.
    pool.on("error", (err) => console.error("postgres pool error:", err.message));
    const db = drizzle(pool, { schema });
    try {
      await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    } catch (e) {
      await pool.end().catch(() => {});
      // Drizzle wraps driver errors; surface the root cause (e.g. TLS or auth failure) in logs.
      let root: unknown = e;
      while (root instanceof Error && root.cause) root = root.cause;
      const msg = root instanceof Error ? root.message : String(root);
      const hint = /self[- ]signed|certificate/i.test(msg)
        ? " Hint: set DATABASE_CA_CERT to your provider's CA certificate (Supabase's is built in; it may have been rotated)."
        : "";
      throw new Error(`Could not connect to or migrate the database: ${msg}.${hint}`);
    }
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
