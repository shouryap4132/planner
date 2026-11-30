/**
 * Production code path: the API on node-postgres over a real Postgres wire-protocol connection
 * (PGlite's socket server stands in for Supabase locally), including migrations, transactions,
 * the change feed, and URL handling for sslmode parameters.
 */
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadServerEnv } from "@pc/config";
import { X509Certificate } from "node:crypto";
import { defaultCaFor, openDatabase, postgresConnection, type DbHandle } from "@pc/database";
import { SUPABASE_ROOT_CA_2021 } from "../../../packages/database/src/supabase-ca.ts";
import { buildApp } from "../src/app.ts";
import { user } from "./helpers.ts";

const port = 55_000 + Math.floor(Math.random() * 5_000);
let pg: PGlite;
let server: PGLiteSocketServer;
let handle: DbHandle;
let app: Awaited<ReturnType<typeof buildApp>>;

beforeAll(async () => {
  pg = new PGlite();
  server = new PGLiteSocketServer({ db: pg, port, host: "127.0.0.1" });
  await server.start();
  // sslmode in the URL (as Supabase dashboards show it) must not override the explicit setting.
  handle = await openDatabase({
    kind: "postgres",
    url: `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?sslmode=require`,
    ssl: "disable",
    poolMax: 3,
  });
  app = await buildApp({ db: handle.db, env: loadServerEnv({ NODE_ENV: "test", AUTH_RATE_LIMIT_PER_MIN: "1000" }) });
  await app.ready();
}, 60_000);

afterAll(async () => {
  await app?.close();
  await handle?.close();
  await server?.stop();
  await pg?.close();
});

describe("API on node-postgres (production driver)", () => {
  it("runs migrations, auth, versioned writes, conflicts, and the change feed", async () => {
    const u = await user(app);
    const c = (await u.call("POST", "/v1/classes", { name: "Chemistry", color: "#4CB782" })).json();
    const a = (await u.call("POST", "/v1/assignments", { title: "Lab", classId: c.id, kind: "exam", dueAt: "2026-12-03T08:00:00Z" })).json();
    expect(a).toMatchObject({ version: 1, kind: "exam", dueAt: "2026-12-03T08:00:00.000Z" });

    const edited = await u.call("PATCH", `/v1/assignments/${a.id}`, { title: "Lab report", baseVersion: 1 });
    expect(edited.json()).toMatchObject({ version: 2, kind: "exam" });
    expect((await u.call("PATCH", `/v1/assignments/${a.id}`, { title: "stale", baseVersion: 1 })).statusCode).toBe(409);

    const feed = (await u.call("GET", "/v1/sync/changes?since=0")).json();
    expect(feed.changes.map((x: { entity: string }) => x.entity)).toEqual(["class", "assignment", "assignment"]);

    // Idempotent offline replay works through the pool too.
    const id = crypto.randomUUID();
    expect((await u.call("POST", "/v1/notes", { id, title: "n" })).statusCode).toBe(201);
    expect((await u.call("POST", "/v1/notes", { id, title: "n" })).statusCode).toBe(200);
  });

  // Note: re-connecting a second pool is not tested here because PGlite's socket server (the local
  // stand-in for Postgres) resets new connections after the first pool disconnects.

  it("builds TLS settings that verify certificates by default", () => {
    const base = "postgresql://u:p@db.example.com:5432/postgres?sslmode=disable&application_name=planner";
    const verify = postgresConnection({ kind: "postgres", url: base, ca: "PEM" });
    expect(verify.ssl).toEqual({ rejectUnauthorized: true, ca: "PEM" });
    expect(verify.connectionString).not.toContain("sslmode");
    expect(verify.connectionString).toContain("application_name=planner");
    expect(postgresConnection({ kind: "postgres", url: base, ssl: "require" }).ssl).toEqual({ rejectUnauthorized: false });
    expect(postgresConnection({ kind: "postgres", url: base, ssl: "disable" }).ssl).toBe(false);
  });

  it("verifies Supabase hosts against the built-in Supabase root CA", () => {
    const supa = postgresConnection({ kind: "postgres", url: "postgresql://u:p@aws-2-us-east-1.pooler.supabase.com:5432/postgres" });
    expect(supa.ssl).toEqual({ rejectUnauthorized: true, ca: SUPABASE_ROOT_CA_2021 });
    // An explicit CA wins; other hosts use the system CAs; lookalike domains get nothing.
    expect(postgresConnection({ kind: "postgres", url: "postgresql://u:p@db.x.supabase.co/postgres", ca: "PEM" }).ssl).toEqual({ rejectUnauthorized: true, ca: "PEM" });
    expect(defaultCaFor("db.example.com")).toBeUndefined();
    expect(defaultCaFor("evilsupabase.com")).toBeUndefined();
    const cert = new X509Certificate(SUPABASE_ROOT_CA_2021);
    expect(cert.subject).toContain("CN=Supabase Root 2021 CA");
    expect(cert.fingerprint256).toBe("80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA");
  });

  it("fails with a helpful message when the database is unreachable", async () => {
    await expect(
      openDatabase({ kind: "postgres", url: "postgresql://u:p@127.0.0.1:1/postgres", ssl: "disable" }),
    ).rejects.toThrow(/Could not connect to or migrate the database/);
  });
});

describe("server environment", () => {
  it("uses Render's PORT and public URL automatically", () => {
    const env = loadServerEnv({ PORT: "10000", RENDER_EXTERNAL_URL: "https://planner-x.onrender.com/" });
    expect(env.API_PORT).toBe(10000);
    expect(env.webOrigins).toEqual(["https://planner-x.onrender.com"]);
  });

  it("accepts a single-line CA certificate", () => {
    const env = loadServerEnv({ DATABASE_CA_CERT: "-----BEGIN CERTIFICATE-----\\nABC\\n-----END CERTIFICATE-----" });
    expect(env.databaseCaCert.split("\n")).toHaveLength(3);
  });
});
