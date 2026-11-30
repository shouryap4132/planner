import { and, eq, inArray, isNull, lt, lte, ne, gte, or, sql } from "drizzle-orm";
import type { ServerEnv } from "@pc/config";
import { aiJobs, assignments, briefings, captures, emails, externalSources, sourceRefs, users, type Database } from "@pc/database";
import { IntegrationError } from "@pc/integrations";
import type { ChangeDTO, StudySessionProposal } from "@pc/shared-types";
import { syncSource } from "../integrations/sources.ts";
import { loadUserSettings } from "./automation.ts";
import { generateBriefing } from "./briefing.ts";
import { processCapture } from "./captures.ts";
import { anthropicClient, isRetryable, type LlmClient } from "./llm.ts";
import { notify } from "./notify.ts";
import { processIncoming, type AiDeps, type IncomingItem } from "./pipeline.ts";
import { Secrets } from "./secrets.ts";
import { Store } from "./store.ts";
import { isoWeekKey, localDate, localTime, weekdayOf } from "./time.ts";

type Job = typeof aiJobs.$inferSelect;
const STALE_MS = 10 * 60_000;
const SYNC_EVERY_MS = 20 * 60_000;

export class PermanentError extends Error {}

/**
 * Owns the AI pipeline's runtime: the durable job queue (idempotent, retried with backoff), the
 * scheduler (source syncs, deadline reminders, briefings) and shared dependencies.
 */
export class AiEngine {
  readonly store: Store;
  readonly secrets: Secrets;
  readonly llm: LlmClient | null;
  readonly fetch: typeof fetch;
  readonly now: () => Date;
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;
  private lastSchedule = 0;
  log: (msg: string, extra?: unknown) => void = () => {};

  constructor(
    readonly db: Database,
    readonly env: ServerEnv,
    publish: (userId: string, change: ChangeDTO) => void,
    opts: { llm?: LlmClient | null; fetch?: typeof fetch; now?: () => Date } = {},
  ) {
    this.store = new Store(db, publish);
    this.secrets = new Secrets(env);
    this.llm = opts.llm !== undefined ? opts.llm : env.ANTHROPIC_API_KEY ? anthropicClient(env.ANTHROPIC_API_KEY, env.AI_MODEL) : null;
    this.fetch = opts.fetch ?? fetch;
    this.now = opts.now ?? (() => new Date());
  }

  deps(): AiDeps {
    return { db: this.db, store: this.store, llm: this.llm, now: this.now };
  }

  /** Adds a job unless one with the same key exists for this user (idempotency). */
  async enqueue(userId: string, kind: string, key: string, payload: Record<string, unknown>, runAt?: Date) {
    const [row] = await this.db
      .insert(aiJobs)
      .values({ userId, kind, idempotencyKey: key, payload, runAt: runAt ?? this.now() })
      .onConflictDoNothing({ target: [aiJobs.userId, aiJobs.idempotencyKey] })
      .returning();
    if (row) this.kick();
    return { id: row?.id ?? null, created: !!row };
  }

  /** Re-queues a failed or dead job now (the user pressed Retry). */
  async retry(userId: string, jobId: string) {
    const [row] = await this.db
      .update(aiJobs)
      .set({ status: "queued", runAt: this.now(), attempts: 0, lastError: null, updatedAt: new Date() })
      .where(and(eq(aiJobs.id, jobId), eq(aiJobs.userId, userId), inArray(aiJobs.status, ["failed", "dead"])))
      .returning();
    if (row) {
      if (row.kind === "process_capture") await this.db.update(captures).set({ status: "processing", error: null }).where(eq(captures.id, String((row.payload as { captureId?: string }).captureId)));
      this.kick();
    }
    return row ?? null;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), 15_000);
    this.timer.unref();
    void this.tick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Runs soon (used right after enqueueing interactive work like a capture). */
  kick() {
    if (!this.timer) return; // tests drive tick() explicitly
    setImmediate(() => void this.tick());
  }

  /** One pass: due jobs, then (at most once a minute) the scheduler. Overlapping calls share one pass. */
  tick(): Promise<void> {
    if (this.ticking) return this.ticking;
    this.ticking = (async () => {
      try {
        for (let i = 0; i < 5; i++) if (!(await this.runDue(10))) break;
        if (Date.now() - this.lastSchedule > 60_000) {
          this.lastSchedule = Date.now();
          await this.schedule();
          await this.runDue(10);
        }
      } catch (e) {
        this.log("ai tick failed", e);
      } finally {
        this.ticking = null;
      }
    })();
    return this.ticking;
  }

  /** Claims and runs up to `limit` due jobs; returns how many ran. */
  async runDue(limit: number) {
    const now = this.now();
    const due = await this.db
      .select({ id: aiJobs.id })
      .from(aiJobs)
      .where(or(and(inArray(aiJobs.status, ["queued", "failed"]), lte(aiJobs.runAt, now)), and(eq(aiJobs.status, "running"), lt(aiJobs.lockedAt, new Date(now.getTime() - STALE_MS)))))
      .orderBy(aiJobs.runAt)
      .limit(limit);
    let ran = 0;
    for (const { id } of due) {
      // Atomic claim: only one worker can move a job to "running".
      const [job] = await this.db
        .update(aiJobs)
        .set({ status: "running", lockedAt: now, attempts: sql`${aiJobs.attempts} + 1`, updatedAt: new Date() })
        .where(and(eq(aiJobs.id, id), or(inArray(aiJobs.status, ["queued", "failed"]), and(eq(aiJobs.status, "running"), lt(aiJobs.lockedAt, new Date(now.getTime() - STALE_MS))))))
        .returning();
      if (!job) continue;
      ran++;
      await this.execute(job);
    }
    return ran;
  }

  private async execute(job: Job) {
    try {
      const result = await this.handle(job);
      await this.db.update(aiJobs).set({ status: "succeeded", result: (result ?? {}) as object, lastError: null, lockedAt: null, updatedAt: new Date() }).where(eq(aiJobs.id, job.id));
    } catch (e) {
      const message = (e as Error).message ?? String(e);
      const retryable = !(e instanceof PermanentError) && (e instanceof IntegrationError ? e.retryable : isRetryable(e));
      const dead = !retryable || job.attempts >= job.maxAttempts;
      const backoff = Math.min(3_600_000, 30_000 * 2 ** (job.attempts - 1));
      await this.db
        .update(aiJobs)
        .set({ status: dead ? "dead" : "failed", lastError: message.slice(0, 2000), lockedAt: null, runAt: new Date(this.now().getTime() + backoff), updatedAt: new Date() })
        .where(eq(aiJobs.id, job.id));
      this.log(`ai job ${job.kind} ${dead ? "gave up" : "will retry"}: ${message}`);
      if (dead) {
        if (job.kind === "process_capture") await this.db.update(captures).set({ status: "failed", error: message.slice(0, 1000) }).where(eq(captures.id, String((job.payload as { captureId?: string }).captureId)));
        await notify(this.db, job.userId, { kind: "job_failed", title: "Some updates couldn't be processed", body: message.slice(0, 300), link: "/settings#ai-activity", groupKey: "job_failed" });
      }
    }
  }

  private async handle(job: Job): Promise<unknown> {
    const p = job.payload as Record<string, unknown>;
    switch (job.kind) {
      case "process_item": {
        const input = { ...(p as unknown as IncomingItem), sentAt: p.sentAt ? new Date(String(p.sentAt)) : null };
        if (input.emailId) {
          const [m] = await this.db.select().from(emails).where(and(eq(emails.id, input.emailId), eq(emails.userId, job.userId)));
          if (!m) throw new PermanentError("Email no longer exists");
          if (m.processedAt) return { skipped: "already processed" };
          Object.assign(input, { text: m.body ?? m.snippet ?? "", subject: m.subject, from: m.fromAddress, sentAt: m.receivedAt });
        }
        return processIncoming(this.deps(), job.userId, input);
      }
      case "process_capture":
        return processCapture(this.deps(), job.userId, String(p.captureId));
      case "sync_source":
        return syncSource(this, String(p.sourceId), (p.trigger as "manual") ?? "scheduled");
      case "briefing": {
        const { tz, automation } = await loadUserSettings(this.db, job.userId);
        const r = await generateBriefing(this.db, this.llm, job.userId, p.kind as "daily" | "weekly", this.now(), tz, { notify: true });
        const scheduled = automation.autoScheduleStudy ? await this.scheduleStudy(job.userId, r.briefing.content.studyPlan) : 0;
        return { briefingId: r.briefing.id, changed: r.changed, scheduledStudySessions: scheduled };
      }
      default:
        throw new PermanentError(`Unknown job kind ${job.kind}`);
    }
  }

  /**
   * Adds proposed study sessions to the calendar (only when the user enabled automatic scheduling).
   * Proposals are already placed in free time; each is added at most once, and nothing existing moves.
   */
  async scheduleStudy(userId: string, plan: StudySessionProposal[]) {
    let added = 0;
    for (const s of plan) {
      const externalId = `study:${s.assignmentId}:${s.startsAt}`;
      const [seen] = await this.db.select({ id: sourceRefs.id }).from(sourceRefs).where(and(eq(sourceRefs.userId, userId), eq(sourceRefs.sourceKind, "manual"), eq(sourceRefs.externalId, externalId)));
      if (seen) continue;
      const ev = await this.store.createEvent(userId, { title: s.title, classId: s.classId, category: "study", description: s.reason, startsAt: new Date(s.startsAt), endsAt: new Date(s.endsAt), source: "manual" }, { sourceKind: "manual", reason: "Automatic study scheduling" });
      await this.store.linkSource(userId, { sourceKind: "manual", externalId, entity: "event", entityId: ev.id, snapshot: s });
      added++;
    }
    if (added) await notify(this.db, userId, { kind: "new_item", title: `Added ${added} study session${added > 1 ? "s" : ""}`, body: "Placed in free time before your tests. Edit or delete them like any event.", link: "/calendar", groupKey: "study:auto" });
    return added;
  }

  /** Periodic work: source syncs, deadline reminders, scheduled briefings. */
  async schedule() {
    const now = this.now();
    const bucket = Math.floor(now.getTime() / SYNC_EVERY_MS);
    const stale = await this.db
      .select()
      .from(externalSources)
      .where(and(inArray(externalSources.status, ["connected", "error"]), or(isNull(externalSources.lastSyncedAt), lt(externalSources.lastSyncedAt, new Date(now.getTime() - SYNC_EVERY_MS)))));
    for (const s of stale) await this.enqueue(s.userId, "sync_source", `sync:${s.id}:${bucket}`, { sourceId: s.id });

    for (const { id: userId } of await this.db.select({ id: users.id }).from(users)) {
      const { tz, automation } = await loadUserSettings(this.db, userId);
      const today = localDate(now, tz);
      const time = localTime(now, tz);
      if (automation.briefings.daily.enabled && time >= automation.briefings.daily.at) {
        const [has] = await this.db.select({ id: briefings.id }).from(briefings).where(and(eq(briefings.userId, userId), eq(briefings.kind, "daily"), eq(briefings.periodKey, today)));
        if (!has) await this.enqueue(userId, "briefing", `briefing:daily:${today}`, { kind: "daily" });
      }
      const w = automation.briefings.weekly;
      if (w.enabled && weekdayOf(today) === w.weekday && time >= w.at) await this.enqueue(userId, "briefing", `briefing:weekly:${isoWeekKey(today)}:${today}`, { kind: "weekly" });

      if (automation.dueReminderHours > 0) {
        const soon = await this.db
          .select()
          .from(assignments)
          .where(and(eq(assignments.userId, userId), isNull(assignments.deletedAt), ne(assignments.status, "done"), eq(assignments.dueCertainty, "confirmed"), gte(assignments.dueAt, now), lte(assignments.dueAt, new Date(now.getTime() + automation.dueReminderHours * 3_600_000))));
        for (const a of soon) {
          await notify(this.db, userId, {
            kind: "due_soon",
            title: `Due soon: ${a.title}`,
            body: `Due ${new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(a.dueAt!)}`,
            link: `/tasks?focus=${a.id}`,
            groupKey: `due:${a.id}:${a.dueAt!.toISOString()}`,
            once: true,
          });
        }
      }
    }
  }
}
