/**
 * Simulates Supabase's role setup on embedded Postgres and proves our tables are not reachable
 * through Supabase's auto-generated APIs (which run queries as the anon/authenticated roles).
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MIGRATIONS_DIR, schema } from "@pc/database";

let pg: PGlite;

beforeAll(async () => {
  pg = new PGlite();
  // What a fresh Supabase project has: API roles with default grants on everything in public.
  await pg.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    GRANT USAGE ON SCHEMA public TO anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated;
  `);
  await migrate(drizzle(pg, { schema }), { migrationsFolder: MIGRATIONS_DIR });
  await pg.exec(`INSERT INTO users (email, password_hash, display_name) VALUES ('me@example.test', 'scrypt$secret', 'Me')`);
}, 60_000);
afterAll(async () => pg.close());

const asRole = async (role: string, sql: string) => {
  await pg.exec(`SET ROLE ${role}`);
  try {
    return await pg.query(sql);
  } finally {
    await pg.exec("RESET ROLE");
  }
};

describe("Supabase API lockdown", () => {
  it("denies the anon and authenticated roles any access to app tables", async () => {
    for (const role of ["anon", "authenticated"]) {
      await expect(asRole(role, "SELECT * FROM users")).rejects.toThrow(/permission denied/);
      await expect(asRole(role, "SELECT * FROM assignments")).rejects.toThrow(/permission denied/);
      await expect(asRole(role, "INSERT INTO classes (user_id, name) VALUES (gen_random_uuid(), 'x')")).rejects.toThrow(
        /permission denied/,
      );
    }
  });

  it("still hides rows behind RLS even if a privilege is granted back by mistake", async () => {
    await pg.exec("GRANT SELECT ON users TO anon");
    const res = await asRole("anon", "SELECT * FROM users");
    expect(res.rows).toEqual([]);
    await pg.exec("REVOKE SELECT ON users FROM anon");
  });

  it("has row-level security enabled on every app table (new tables must call .enableRLS())", async () => {
    const res = await pg.query<{ relname: string; relrowsecurity: boolean }>(
      `SELECT c.relname, c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'`,
    );
    expect(res.rows.length).toBeGreaterThanOrEqual(15);
    expect(res.rows.filter((r) => !r.relrowsecurity).map((r) => r.relname)).toEqual([]);
  });

  it("leaves the owner (the API's connection) unaffected", async () => {
    const res = await pg.query<{ email: string }>("SELECT email FROM users");
    expect(res.rows.map((r) => r.email)).toEqual(["me@example.test"]);
  });
});
