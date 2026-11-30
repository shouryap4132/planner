import { and, eq } from "drizzle-orm";
import { captures, reviewItems } from "@pc/database";
import type { CaptureDTO, CaptureResult, ExtractedItem, MatchSummary } from "@pc/shared-types";
import { z } from "zod";
import { loadUserSettings } from "./automation.ts";
import { finalizeExtraction, runExtraction } from "./extract.ts";
import { LlmUnavailableError } from "./llm.ts";
import { extractionMemory } from "./memory.ts";
import { applyItem, type AiDeps, type ApplyContext } from "./pipeline.ts";
import { reconcile } from "./reconcile.ts";
import { isValidDate, isValidTime, zonedToUtc } from "./time.ts";
import { EXTRACTED_TYPES, DUE_CERTAINTIES } from "@pc/shared-types";

type CaptureRow = typeof captures.$inferSelect;

export const captureToDTO = (r: CaptureRow): CaptureDTO => ({
  id: r.id,
  classId: r.classId,
  text: r.text,
  status: r.status as CaptureDTO["status"],
  result: (r.result as CaptureResult | null) ?? null,
  error: r.error,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

async function load(deps: AiDeps, userId: string, id: string) {
  const [row] = await deps.db.select().from(captures).where(and(eq(captures.id, id), eq(captures.userId, userId)));
  return row ?? null;
}

async function matchAll(deps: AiDeps, userId: string, tz: string, items: ExtractedItem[], captureId: string) {
  for (const item of items) {
    if (item.type === "announcement") continue;
    const r = await reconcile(deps.db, userId, { title: item.title, type: item.type, classId: item.classId, dueAt: item.dueAt, action: item.action, sourceKind: "class_capture", externalId: `capture:${captureId}:${item.key}` }, tz);
    item.match = { outcome: r.outcome, assignmentId: r.assignmentId, assignmentTitle: r.assignmentTitle, currentDueAt: r.currentDueAt, score: r.score, note: r.note };
  }
}

/** Background step: understand the capture and prepare a preview. Nothing is saved to the calendar here. */
export async function processCapture(deps: AiDeps, userId: string, id: string) {
  const row = await load(deps, userId, id);
  if (!row || row.status !== "processing") return { skipped: true };
  if (!deps.llm) {
    await deps.db.update(captures).set({ status: "failed", error: new LlmUnavailableError().message, updatedAt: new Date() }).where(eq(captures.id, id));
    return { failed: "no_llm" };
  }
  const { tz } = await loadUserSettings(deps.db, userId);
  const classes = await deps.store.classes(userId);
  const ctx = { sourceKind: "class_capture" as const, text: row.text, tz, now: deps.now(), classes, contextClassId: row.classId, memory: await extractionMemory(deps.db, userId, tz, row.classId) };
  const fin = finalizeExtraction(await runExtraction(deps.llm, ctx), ctx);
  await matchAll(deps, userId, tz, fin.items, id);
  const result: CaptureResult = {
    summary: fin.summary,
    classId: fin.classId,
    classConfidence: fin.classConfidence,
    classQuestion: fin.classId ? null : fin.classQuestion ?? "Which class is this update for?",
    topicsCovered: fin.topicsCovered,
    announcements: fin.announcements,
    questions: fin.questions,
    items: fin.items.map((i) => ({ ...i, status: "pending" as const })),
  };
  // From the general capture screen, an unclear class means asking, not guessing.
  const needsClass = !fin.classId && (fin.items.length > 0 || fin.topicsCovered.length > 0);
  await deps.db
    .update(captures)
    .set({ status: needsClass ? "needs_class" : "ready", result, classId: row.classId ?? fin.classId, error: null, updatedAt: new Date() })
    .where(eq(captures.id, id));
  return { items: fin.items.length, needsClass };
}

/** The user answered "which class?": file the capture and its unassigned items there. */
export async function setCaptureClass(deps: AiDeps, userId: string, id: string, classId: string) {
  const row = await load(deps, userId, id);
  if (!row?.result) return null;
  if (!(await deps.store.ownsClass(userId, classId))) throw new Error("Unknown class");
  const { tz } = await loadUserSettings(deps.db, userId);
  const result = row.result as CaptureResult;
  for (const i of result.items) if (!i.classId || i.classId === result.classId) i.classId = classId;
  result.classId = classId;
  result.classConfidence = "high";
  result.classQuestion = null;
  await matchAll(deps, userId, tz, result.items, id);
  const [updated] = await deps.db.update(captures).set({ classId, result, status: "ready", updatedAt: new Date() }).where(eq(captures.id, id)).returning();
  return updated!;
}

export const captureDecisions = z.object({
  items: z
    .array(
      z.object({
        key: z.string(),
        approve: z.boolean(),
        /** For matches: "use_new" date, "keep_current" date, treat as the "same" item, or a "separate" one. */
        resolution: z.enum(["use_new", "keep_current", "same", "separate"]).optional(),
        edits: z
          .object({
            title: z.string().trim().min(1).max(200),
            type: z.enum(EXTRACTED_TYPES),
            classId: z.uuid().nullable(),
            dueDate: z.string().nullable(),
            dueTime: z.string().nullable(),
            dueCertainty: z.enum(DUE_CERTAINTIES),
            description: z.string().max(4000).nullable(),
          })
          .partial()
          .optional(),
      }),
    )
    .min(1)
    .max(50),
});

/** Applies the user's edits to an extracted item, re-deriving the UTC instant in their timezone. */
export function withEdits(item: ExtractedItem, edits: z.infer<typeof captureDecisions>["items"][number]["edits"], tz: string): ExtractedItem {
  if (!edits) return item;
  const next = { ...item, ...Object.fromEntries(Object.entries(edits).filter(([, v]) => v !== undefined)) } as ExtractedItem;
  if ("dueDate" in edits || "dueTime" in edits) {
    if (next.dueDate && !isValidDate(next.dueDate)) throw new Error(`Invalid date "${next.dueDate}"`);
    if (next.dueTime && !isValidTime(next.dueTime)) throw new Error(`Invalid time "${next.dueTime}"`);
    next.dueAt = next.dueDate ? zonedToUtc(next.dueDate, next.dueTime, tz).toISOString() : null;
    next.dateEvidence = next.dueDate ? "Entered by you" : null;
    if (!("dueCertainty" in edits)) next.dueCertainty = next.dueDate ? "confirmed" : "unknown";
  }
  return next;
}

/** Turns the user's choice for a matched item into the outcome to apply. */
export function resolveOutcome(match: MatchSummary, resolution: string | undefined): MatchSummary {
  if (match.outcome === "conflict") return resolution === "keep_current" ? { ...match, outcome: "duplicate" } : { ...match, outcome: "deadline_change" };
  if (match.outcome === "possible_duplicate") {
    if (resolution === "separate") return { outcome: "new" };
    return { ...match, outcome: "duplicate" };
  }
  return match;
}

export async function applyCapture(deps: AiDeps, userId: string, id: string, decisions: z.infer<typeof captureDecisions>) {
  const row = await load(deps, userId, id);
  if (!row?.result) throw new Error("This capture isn't ready yet");
  const { tz } = await loadUserSettings(deps.db, userId);
  const result = row.result as CaptureResult;
  const applied: string[] = [];
  for (const d of decisions.items) {
    const item = result.items.find((i) => i.key === d.key);
    if (!item || item.status !== "pending") continue;
    if (!d.approve) {
      item.status = "rejected";
      continue;
    }
    const edited = withEdits(item, d.edits, tz);
    if (edited.classId && !(await deps.store.ownsClass(userId, edited.classId))) throw new Error("Unknown class");
    // Re-check against the database as it is now; something may have changed since the preview.
    let match: MatchSummary = edited.match;
    if (edited.type !== "announcement") {
      const fresh = await reconcile(deps.db, userId, { title: edited.title, type: edited.type, classId: edited.classId, dueAt: edited.dueAt, action: edited.action, sourceKind: "class_capture", externalId: `capture:${id}:${edited.key}` }, tz);
      match = resolveOutcome(fresh, d.resolution);
    }
    const ctx: ApplyContext = { userId, tz, sourceKind: "class_capture", externalId: `capture:${id}:${edited.key}`, origin: `Class Capture ${row.createdAt.toISOString().slice(0, 10)}` };
    const r = await applyItem(deps, ctx, edited, match);
    Object.assign(item, edited, { status: "applied", appliedEntityId: r.entityId, match });
    applied.push(r.summary);
  }
  const statuses = new Set(result.items.map((i) => i.status));
  const status = statuses.has("pending") ? "ready" : statuses.has("applied") ? (statuses.has("rejected") ? "partial" : "applied") : result.items.length ? "rejected" : "applied";
  const [updated] = await deps.db.update(captures).set({ result, status, updatedAt: new Date() }).where(eq(captures.id, id)).returning();
  return { capture: updated!, applied };
}

// ── Review inbox ────────────────────────────────────────────────────────────

export const reviewDecision = z.object({
  decision: z.enum(["approve", "reject"]),
  resolution: z.enum(["use_new", "keep_current", "same", "separate"]).optional(),
  edits: captureDecisions.shape.items.element.shape.edits,
});

export async function resolveReview(deps: AiDeps, userId: string, id: string, input: z.infer<typeof reviewDecision>, runApproval: (op: Record<string, unknown>) => Promise<string>) {
  const [row] = await deps.db.select().from(reviewItems).where(and(eq(reviewItems.id, id), eq(reviewItems.userId, userId)));
  if (!row) return null;
  if (row.status !== "pending") throw new Error("This item was already handled");
  if (input.decision === "reject") {
    await deps.db.update(reviewItems).set({ status: "rejected", resolvedAt: new Date() }).where(eq(reviewItems.id, id));
    return { status: "rejected", summary: "Dismissed" };
  }
  const proposal = row.proposal as { item?: ExtractedItem; ctx?: ApplyContext; op?: Record<string, unknown> };
  let summary: string;
  if (row.kind === "approval" && proposal.op) {
    summary = await runApproval(proposal.op);
  } else {
    const { tz } = await loadUserSettings(deps.db, userId);
    const item = withEdits(proposal.item!, input.edits, tz);
    if (row.kind === "clarification" && !item.classId) throw new Error("Choose a class first");
    if (item.classId && !(await deps.store.ownsClass(userId, item.classId))) throw new Error("Unknown class");
    const ctx = { ...proposal.ctx!, userId, tz };
    let match: MatchSummary = { outcome: "new" };
    if (item.type !== "announcement") {
      const fresh = await reconcile(deps.db, userId, { title: item.title, type: item.type, classId: item.classId, dueAt: item.dueAt, action: item.action, sourceKind: ctx.sourceKind, externalId: ctx.externalId }, tz);
      match = resolveOutcome(fresh, input.resolution);
    }
    summary = (await applyItem(deps, ctx, item, match)).summary;
  }
  await deps.db.update(reviewItems).set({ status: "approved", resolvedAt: new Date() }).where(eq(reviewItems.id, id));
  return { status: "approved", summary };
}
