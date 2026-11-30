import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { aiConversations, aiJobs, aiMessages, briefings, captures, emails, externalSources, notifications, reviewItems } from "@pc/database";
import type { AiStatusDTO, EmailDTO, NotificationDTO, ReviewItemDTO, SourceKind } from "@pc/shared-types";
import { idParam, z } from "@pc/validation";
import { automationPatch, loadUserSettings, saveAutomation } from "../ai/automation.ts";
import { briefingToDTO, generateBriefing } from "../ai/briefing.ts";
import { applyCapture, captureDecisions, captureToDTO, resolveReview, reviewDecision, setCaptureClass } from "../ai/captures.ts";
import { chatTurn, messageToDTO } from "../ai/chat.ts";
import type { AiEngine } from "../ai/engine.ts";
import { LlmUnavailableError } from "../ai/llm.ts";
import { classTimeline } from "../ai/memory.ts";
import { prioritize, proposeStudySessions } from "../ai/priorities.ts";
import { badRequest, HttpError, notFound } from "../lib/errors.ts";
import { parse } from "../lib/validate.ts";
import { googleConfig } from "../integrations/sources.ts";

const reviewToDTO = (r: typeof reviewItems.$inferSelect): ReviewItemDTO => ({
  id: r.id,
  kind: r.kind as ReviewItemDTO["kind"],
  title: r.title ?? "Review",
  reason: r.reason,
  sourceKind: r.sourceKind as SourceKind | null,
  confidence: r.confidence as ReviewItemDTO["confidence"],
  proposal: r.proposal as Record<string, unknown>,
  evidence: r.evidence as ReviewItemDTO["evidence"],
  status: r.status as ReviewItemDTO["status"],
  createdAt: r.createdAt.toISOString(),
});

const notificationToDTO = (n: typeof notifications.$inferSelect): NotificationDTO => ({
  id: n.id,
  kind: n.kind,
  title: n.title,
  body: n.body,
  link: n.link,
  count: n.count,
  readAt: n.readAt?.toISOString() ?? null,
  createdAt: n.createdAt.toISOString(),
  updatedAt: n.updatedAt.toISOString(),
});

const emailToDTO = (e: typeof emails.$inferSelect, kind: string, withBody = false): EmailDTO => ({
  id: e.id,
  sourceKind: kind as SourceKind,
  from: e.fromAddress,
  to: e.toAddress,
  subject: e.subject,
  snippet: e.snippet,
  ...(withBody ? { body: e.body } : {}),
  receivedAt: e.receivedAt.toISOString(),
  classId: e.classId,
  relevant: e.relevant,
  summary: (e.classification as { summary?: string } | null)?.summary ?? null,
});

/** Maps engine errors to clear HTTP responses. */
function fail(e: unknown): never {
  if (e instanceof LlmUnavailableError) throw new HttpError(503, "ai_unavailable", e.message);
  if (e instanceof HttpError) throw e;
  throw badRequest((e as Error).message);
}

export function registerAiRoutes(app: FastifyInstance, engine: AiEngine) {
  const { db } = engine;
  const uid = (req: { auth: { user: { id: string } } | null }) => req.auth!.user.id;

  app.get("/v1/ai/status", async (req): Promise<AiStatusDTO> => {
    const userId = uid(req);
    const [[pending], [unread], jobs] = await Promise.all([
      db.select({ n: sql<number>`count(*)::int` }).from(reviewItems).where(and(eq(reviewItems.userId, userId), eq(reviewItems.status, "pending"))),
      db.select({ n: sql<number>`count(*)::int` }).from(notifications).where(and(eq(notifications.userId, userId), isNull(notifications.readAt))),
      db.select({ status: aiJobs.status, n: sql<number>`count(*)::int` }).from(aiJobs).where(eq(aiJobs.userId, userId)).groupBy(aiJobs.status),
    ]);
    const count = (s: string) => jobs.find((j) => j.status === s)?.n ?? 0;
    return {
      claude: !!engine.llm,
      model: engine.llm?.model ?? engine.env.AI_MODEL,
      google: !!googleConfig(engine),
      pendingReview: pending?.n ?? 0,
      unreadNotifications: unread?.n ?? 0,
      jobs: { queued: count("queued") + count("running"), failed: count("failed"), dead: count("dead") },
    };
  });

  // ── Class Capture ─────────────────────────────────────────────────────────

  app.post("/v1/ai/captures", async (req, reply) => {
    const userId = uid(req);
    const body = parse(z.object({ text: z.string().trim().min(3).max(10_000), classId: z.uuid().nullable().optional() }), req.body);
    if (!engine.llm) fail(new LlmUnavailableError());
    if (!(await engine.store.ownsClass(userId, body.classId))) throw badRequest("classId does not refer to one of your classes");
    const [row] = await db.insert(captures).values({ userId, text: body.text, classId: body.classId ?? null }).returning();
    await engine.enqueue(userId, "process_capture", `capture:${row!.id}`, { captureId: row!.id });
    reply.code(202);
    return captureToDTO(row!);
  });

  app.get("/v1/ai/captures", async (req) => {
    const q = parse(z.object({ classId: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(100).default(20) }), req.query);
    const rows = await db.select().from(captures).where(and(eq(captures.userId, uid(req)), q.classId ? eq(captures.classId, q.classId) : sql`true`)).orderBy(desc(captures.createdAt)).limit(q.limit);
    return rows.map(captureToDTO);
  });

  app.get("/v1/ai/captures/:id", async (req) => {
    const { id } = parse(idParam, req.params);
    const [row] = await db.select().from(captures).where(and(eq(captures.id, id), eq(captures.userId, uid(req))));
    if (!row) throw notFound("Capture");
    return captureToDTO(row);
  });

  app.post("/v1/ai/captures/:id/class", async (req) => {
    const { id } = parse(idParam, req.params);
    const { classId } = parse(z.object({ classId: z.uuid() }), req.body);
    const row = await setCaptureClass(engine.deps(), uid(req), id, classId).catch(fail);
    if (!row) throw notFound("Capture");
    return captureToDTO(row);
  });

  app.post("/v1/ai/captures/:id/apply", async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(captureDecisions, req.body);
    const r = await applyCapture(engine.deps(), uid(req), id, body).catch(fail);
    return { capture: captureToDTO(r.capture), applied: r.applied };
  });

  // ── Review inbox ──────────────────────────────────────────────────────────

  app.get("/v1/ai/review", async (req) => {
    const q = parse(z.object({ status: z.enum(["pending", "approved", "rejected"]).default("pending") }), req.query);
    const rows = await db.select().from(reviewItems).where(and(eq(reviewItems.userId, uid(req)), eq(reviewItems.status, q.status))).orderBy(desc(reviewItems.createdAt)).limit(100);
    return rows.map(reviewToDTO);
  });

  app.post("/v1/ai/review/:id", async (req) => {
    const userId = uid(req);
    const { id } = parse(idParam, req.params);
    const body = parse(reviewDecision, req.body);
    const r = await resolveReview(engine.deps(), userId, id, body, async (op) => {
      if (op.type === "delete_event") {
        const ev = await engine.store.deleteEvent(userId, String(op.eventId), { sourceKind: "manual", reason: "Deletion approved in the inbox" });
        return `Deleted "${ev.title}"`;
      }
      throw new Error("Unknown approval");
    }).catch(fail);
    if (!r) throw notFound("Review item");
    return r;
  });

  // ── Notifications ─────────────────────────────────────────────────────────

  app.get("/v1/ai/notifications", async (req) => {
    const rows = await db.select().from(notifications).where(eq(notifications.userId, uid(req))).orderBy(desc(notifications.updatedAt)).limit(50);
    return rows.map(notificationToDTO);
  });

  app.post("/v1/ai/notifications/read", async (req) => {
    const body = parse(z.object({ ids: z.array(z.uuid()).max(100).optional() }), req.body ?? {});
    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.userId, uid(req)), isNull(notifications.readAt), body.ids?.length ? inArray(notifications.id, body.ids) : sql`true`));
    return { ok: true };
  });

  // ── Emails ────────────────────────────────────────────────────────────────

  app.get("/v1/ai/emails", async (req) => {
    const q = parse(z.object({ classId: z.uuid().optional(), relevant: z.enum(["true", "false"]).optional(), limit: z.coerce.number().int().min(1).max(100).default(30) }), req.query);
    const rows = await db
      .select({ e: emails, kind: externalSources.kind })
      .from(emails)
      .innerJoin(externalSources, eq(externalSources.id, emails.sourceId))
      .where(and(eq(emails.userId, uid(req)), q.classId ? eq(emails.classId, q.classId) : sql`true`, q.relevant ? eq(emails.relevant, q.relevant === "true") : sql`true`))
      .orderBy(desc(emails.receivedAt))
      .limit(q.limit);
    return rows.map(({ e, kind }) => emailToDTO(e, kind));
  });

  app.get("/v1/ai/emails/:id", async (req) => {
    const { id } = parse(idParam, req.params);
    const [row] = await db.select({ e: emails, kind: externalSources.kind }).from(emails).innerJoin(externalSources, eq(externalSources.id, emails.sourceId)).where(and(eq(emails.id, id), eq(emails.userId, uid(req))));
    if (!row) throw notFound("Email");
    return emailToDTO(row.e, row.kind, true);
  });

  // ── Chat ──────────────────────────────────────────────────────────────────

  app.get("/v1/ai/conversations", async (req) => {
    const rows = await db.select().from(aiConversations).where(eq(aiConversations.userId, uid(req))).orderBy(desc(aiConversations.updatedAt)).limit(30);
    return rows.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt.toISOString() }));
  });

  app.get("/v1/ai/conversations/:id/messages", async (req) => {
    const { id } = parse(idParam, req.params);
    const rows = await db.select().from(aiMessages).where(and(eq(aiMessages.conversationId, id), eq(aiMessages.userId, uid(req)))).orderBy(asc(aiMessages.id));
    // Only messages with display text are shown; tool traffic stays internal.
    return rows.filter((m) => m.display).map(messageToDTO);
  });

  app.delete("/v1/ai/conversations/:id", async (req, reply) => {
    const { id } = parse(idParam, req.params);
    await db.delete(aiConversations).where(and(eq(aiConversations.id, id), eq(aiConversations.userId, uid(req))));
    reply.code(204);
  });

  app.post("/v1/ai/chat", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const body = parse(z.object({ conversationId: z.uuid().nullable().optional(), message: z.string().trim().min(1).max(8000), classId: z.uuid().nullable().optional() }), req.body);
    return chatTurn(engine, uid(req), body).catch(fail);
  });

  // ── Briefings, priorities, memory ─────────────────────────────────────────

  app.get("/v1/ai/briefings/latest", async (req) => {
    const q = parse(z.object({ kind: z.enum(["daily", "weekly"]).default("daily") }), req.query);
    const [row] = await db.select().from(briefings).where(and(eq(briefings.userId, uid(req)), eq(briefings.kind, q.kind))).orderBy(desc(briefings.updatedAt)).limit(1);
    return row ? briefingToDTO(row) : null;
  });

  app.post("/v1/ai/briefings", async (req) => {
    const userId = uid(req);
    const { kind } = parse(z.object({ kind: z.enum(["daily", "weekly"]) }), req.body);
    const { tz } = await loadUserSettings(db, userId);
    const r = await generateBriefing(db, engine.llm, userId, kind, engine.now(), tz).catch(fail);
    return r.briefing;
  });

  app.get("/v1/ai/priorities", async (req) => {
    const userId = uid(req);
    const { tz } = await loadUserSettings(db, userId);
    const now = engine.now();
    const p = await prioritize(db, userId, now, tz);
    return { ...p, studyPlan: await proposeStudySessions(db, userId, now, tz, p.items) };
  });

  app.get("/v1/ai/classes/:id/timeline", async (req) => {
    const userId = uid(req);
    const { id } = parse(idParam, req.params);
    const { tz } = await loadUserSettings(db, userId);
    const t = await classTimeline(db, userId, id, tz);
    if (!t) throw notFound("Class");
    return t;
  });

  // ── Automation settings and activity ──────────────────────────────────────

  app.get("/v1/ai/automation", async (req) => (await loadUserSettings(db, uid(req))).automation);
  app.patch("/v1/ai/automation", async (req) => saveAutomation(db, uid(req), parse(automationPatch, req.body)));

  app.get("/v1/ai/jobs", async (req) => {
    const rows = await db.select().from(aiJobs).where(eq(aiJobs.userId, uid(req))).orderBy(desc(aiJobs.updatedAt)).limit(50);
    return rows.map((j) => ({
      id: j.id,
      kind: j.kind,
      status: j.status,
      attempts: j.attempts,
      lastError: j.lastError,
      updatedAt: j.updatedAt.toISOString(),
      runAt: j.runAt.toISOString(),
      steps: (j.result as { steps?: string[] } | null)?.steps ?? null,
    }));
  });

  app.post("/v1/ai/jobs/:id/retry", async (req) => {
    const { id } = parse(idParam, req.params);
    const row = await engine.retry(uid(req), id);
    if (!row) throw badRequest("Only failed jobs can be retried");
    return { ok: true };
  });
}
