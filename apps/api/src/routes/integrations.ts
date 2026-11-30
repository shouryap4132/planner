import { timingSafeEqual } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { externalSources, syncRuns } from "@pc/database";
import { IntegrationError } from "@pc/integrations";
import { idParam, z } from "@pc/validation";
import type { AiEngine } from "../ai/engine.ts";
import { HttpError, notFound } from "../lib/errors.ts";
import { parse } from "../lib/validate.ts";
import { connectCanvasIcs, connectionToDTO, finishGoogleConnect, GOOGLE_KINDS, startGoogleConnect } from "../integrations/sources.ts";

const integrationError = (e: unknown): never => {
  if (e instanceof IntegrationError) throw new HttpError(e.code === "invalid_config" || e.code === "auth" ? 400 : 502, `integration_${e.code}`, e.message);
  throw e;
};

const page = (title: string, message: string) =>
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><body style="font-family:system-ui;max-width:420px;margin:80px auto;padding:0 16px;line-height:1.5"><h2>${title}</h2><p>${message}</p><p>You can close this window and return to Planner.</p></body>`;
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function registerIntegrationRoutes(app: FastifyInstance, engine: AiEngine) {
  const { db } = engine;
  const uid = (req: { auth: { user: { id: string } } | null }) => req.auth!.user.id;

  app.get("/v1/integrations", async (req) => {
    const rows = await db.select().from(externalSources).where(eq(externalSources.userId, uid(req))).orderBy(externalSources.createdAt);
    return rows.map(connectionToDTO);
  });

  app.post("/v1/integrations/canvas-ics", async (req, reply) => {
    const body = parse(z.object({ url: z.string().trim().min(10).max(2000), label: z.string().trim().max(60).optional() }), req.body);
    const row = await connectCanvasIcs(engine, uid(req), body.url, body.label).catch(integrationError);
    reply.code(201);
    return connectionToDTO(row);
  });

  app.post("/v1/integrations/google/start", async (req) => {
    const body = parse(z.object({ kind: z.enum(GOOGLE_KINDS), loginHint: z.email().optional() }), req.body);
    const url = await startGoogleConnect(engine, uid(req), body.kind, body.loginHint).catch(integrationError);
    return { url };
  });

  /** Public (no session needed): opened in the system browser; the one-time state identifies the user. */
  app.get("/v1/integrations/google/callback", async (req, reply) => {
    const q = req.query as { code?: string; state?: string; error?: string };
    reply.type("text/html");
    if (q.error || !q.code || !q.state) return page("Not connected", escapeHtml(q.error ? `Google said: ${q.error}` : "The sign-in was cancelled."));
    try {
      const r = await finishGoogleConnect(engine, q.state, q.code);
      return page("Connected", `${escapeHtml(r.account)} is connected. New email will start syncing in a moment.`);
    } catch (e) {
      reply.code(400);
      return page("Not connected", escapeHtml((e as Error).message));
    }
  });

  app.post("/v1/integrations/:id/sync", async (req) => {
    const userId = uid(req);
    const { id } = parse(idParam, req.params);
    const [src] = await db.select().from(externalSources).where(and(eq(externalSources.id, id), eq(externalSources.userId, userId)));
    if (!src) throw notFound("Connection");
    await engine.enqueue(userId, "sync_source", `sync:${id}:manual:${Date.now()}`, { sourceId: id, trigger: "manual" });
    return { ok: true };
  });

  app.get("/v1/integrations/:id/runs", async (req) => {
    const { id } = parse(idParam, req.params);
    const rows = await db.select().from(syncRuns).where(and(eq(syncRuns.sourceId, id), eq(syncRuns.userId, uid(req)))).orderBy(desc(syncRuns.startedAt)).limit(10);
    return rows.map((r) => ({ id: r.id, status: r.status, trigger: r.trigger, stats: r.stats, error: r.error, startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null }));
  });

  /** Disconnect: deletes stored credentials and the connection. Records already imported stay. */
  app.delete("/v1/integrations/:id", async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const [row] = await db.delete(externalSources).where(and(eq(externalSources.id, id), eq(externalSources.userId, uid(req)))).returning();
    if (!row) throw notFound("Connection");
    reply.code(204);
  });

  /**
   * Lets an external scheduler (e.g. a free cron service) wake a sleeping free-tier server and run due
   * work. Requires CRON_SECRET; disabled when it isn't set.
   */
  app.post("/v1/cron/tick", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const secret = engine.env.CRON_SECRET;
    const given = String(req.headers["x-cron-secret"] ?? "");
    if (!secret || given.length !== secret.length || !timingSafeEqual(Buffer.from(given), Buffer.from(secret))) throw new HttpError(401, "unauthorized", "Bad cron secret");
    await engine.tick();
    return { ok: true };
  });
}
