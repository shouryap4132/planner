import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { classes, emails, reviewItems, sourceRefs, type Database } from "@pc/database";
import type { AssignmentKind, AutomationConfig, ExtractedItem, MatchSummary, SourceKind } from "@pc/shared-types";
import { decideFor, loadUserSettings } from "./automation.ts";
import { finalizeExtraction, runExtraction, type FinalExtraction } from "./extract.ts";
import { LlmUnavailableError, type LlmClient } from "./llm.ts";
import { extractionMemory } from "./memory.ts";
import { notify } from "./notify.ts";
import { reconcile, type Reconciled } from "./reconcile.ts";
import { Store } from "./store.ts";
import { matchClass, normalize } from "./text.ts";
import { addDays, localDate, localTime, zonedToUtc } from "./time.ts";

export interface AiDeps {
  db: Database;
  store: Store;
  llm: LlmClient | null;
  now: () => Date;
}

/** A pre-structured item from a feed (Canvas ICS): no AI needed to read it. */
export interface FeedItem {
  uid: string;
  kind: "assignment" | "event";
  title: string;
  courseName: string | null;
  startsAt: string;
  endsAt: string | null;
  allDay: boolean;
  description: string | null;
  url: string | null;
}

export interface IncomingItem {
  sourceKind: SourceKind;
  sourceId?: string | null;
  /** Stable provider id; with sourceKind it makes processing idempotent. */
  externalId: string;
  kind: "email" | "feed";
  text?: string;
  subject?: string | null;
  from?: string | null;
  sentAt?: Date | null;
  emailId?: string;
  feed?: FeedItem;
}

export interface ItemOutcome {
  key: string;
  title: string;
  outcome: MatchSummary["outcome"];
  decision: "applied" | "review" | "ignored" | "linked";
  reason: string;
  entityId?: string | null;
  reviewId?: string | null;
}

export interface ProcessResult {
  steps: string[];
  relevant: boolean;
  summary: string | null;
  items: ItemOutcome[];
}

const KIND_OF: Record<string, AssignmentKind> = { exam: "exam", quiz: "quiz", project: "project", reading: "reading", assignment: "assignment", other: "other" };
const LABEL: Record<string, string> = { exam: "exam", quiz: "quiz", project: "project", reading: "reading", assignment: "assignment", other: "item" };

const stripRecon = (r: Reconciled): MatchSummary => ({
  outcome: r.outcome,
  assignmentId: r.assignmentId,
  assignmentTitle: r.assignmentTitle,
  currentDueAt: r.currentDueAt,
  score: r.score,
  note: r.note,
});

// ── Applying one item ───────────────────────────────────────────────────────

export interface ApplyContext {
  userId: string;
  tz: string;
  sourceKind: SourceKind;
  sourceId?: string | null;
  externalId: string;
  /** Short reference shown in history and evidence ("Email: Chemistry Unit Test"). */
  origin: string;
}

/** Executes the outcome for an approved/trusted item. Returns the canonical assignment id. */
export async function applyItem(deps: AiDeps, ctx: ApplyContext, item: ExtractedItem, recon: Reconciled | MatchSummary): Promise<{ entityId: string | null; summary: string }> {
  const { store } = deps;
  const prov = { sourceKind: ctx.sourceKind, reason: ctx.origin, evidence: item.dateEvidence };
  const snapshot = { title: item.title, dueAt: item.dueAt, evidence: item.dateEvidence, origin: ctx.origin };
  const link = (entityId: string) =>
    store.linkSource(ctx.userId, { sourceKind: ctx.sourceKind, sourceId: ctx.sourceId, externalId: ctx.externalId, entity: "assignment", entityId, snapshot });

  if (item.type === "announcement") {
    const note = await store.createNote(ctx.userId, {
      classId: item.classId,
      title: `Announcement: ${item.title}`.slice(0, 200),
      body: [item.description, item.dateEvidence ? `When: ${item.dateEvidence}` : null, `Source: ${ctx.origin}`].filter(Boolean).join("\n\n"),
    });
    await notify(deps.db, ctx.userId, { kind: "announcement", title: `Announcement: ${item.title}`, body: item.description, link: item.classId ? `/classes/${item.classId}` : "/inbox", groupKey: `announce:${item.classId ?? "none"}` });
    return { entityId: note.id, summary: `Saved announcement "${item.title}"` };
  }

  const existingId = recon.assignmentId;
  if ((recon.outcome === "duplicate" || recon.outcome === "possible_duplicate") && existingId) {
    const a = await store.assignment(ctx.userId, existingId);
    if (a) {
      const d = (a.details ?? {}) as Record<string, string[]>;
      const union = (x: string[] = [], y: string[] = []) => [...new Set([...x, ...y])];
      const details = { ...d, topics: union(d.topics, item.topics), studyMaterial: union(d.studyMaterial, item.studyMaterial), followUps: union(d.followUps, item.followUps) };
      const patch: Record<string, unknown> = {};
      if (JSON.stringify(details) !== JSON.stringify(d)) patch.details = details;
      if (!a.dueAt && item.dueAt) Object.assign(patch, { dueAt: new Date(item.dueAt), dueCertainty: item.dueCertainty });
      if (Object.keys(patch).length) await store.updateAssignment(ctx.userId, a.id, patch, prov);
      await link(a.id);
      return { entityId: a.id, summary: `Linked to existing "${a.title}"` };
    }
  }

  if ((recon.outcome === "deadline_change" || recon.outcome === "conflict") && existingId) {
    const a = await store.assignment(ctx.userId, existingId);
    if (a) {
      const newDue = item.dueAt ? new Date(item.dueAt) : null;
      await store.updateAssignment(ctx.userId, a.id, { dueAt: newDue, dueCertainty: item.dueCertainty }, { ...prov, reason: `Deadline changed (${ctx.origin})` });
      const eventId = (a.details as { eventId?: string } | null)?.eventId;
      if (eventId && newDue && item.dueDate) {
        const ev = await store.event(ctx.userId, eventId);
        if (ev) await store.updateEvent(ctx.userId, eventId, eventTimes(item, ctx.tz), prov).catch(() => {});
      }
      await link(a.id);
      const from = a.dueAt ? localDate(a.dueAt, ctx.tz) : "no date";
      const to = item.dueDate ?? "no date";
      await notify(deps.db, ctx.userId, { kind: "deadline_changed", title: `Deadline moved: ${a.title}`, body: `${from} → ${to} (${ctx.origin})`, link: `/tasks?focus=${a.id}`, groupKey: `deadline:${a.id}` });
      return { entityId: a.id, summary: `Moved "${a.title}" from ${from} to ${to}` };
    }
  }

  // New canonical record.
  const created = await store.createAssignment(
    ctx.userId,
    {
      title: item.title,
      description: item.description,
      classId: item.classId,
      kind: KIND_OF[item.type] ?? "other",
      dueAt: item.dueAt ? new Date(item.dueAt) : null,
      dueCertainty: item.dueCertainty,
      details: { topics: item.topics, studyMaterial: item.studyMaterial, followUps: item.followUps },
    },
    prov,
  );
  if (item.requiresCalendarEntry && item.dueDate) {
    const ev = await store.createEvent(
      ctx.userId,
      { title: item.title, classId: item.classId, category: item.type === "exam" || item.type === "quiz" ? "exam" : "other", description: item.description, ...eventTimes(item, ctx.tz) },
      prov,
    );
    await store.updateAssignment(ctx.userId, created.id, { details: { ...(created.details as object), eventId: ev.id } }, prov);
  }
  await link(created.id);
  const isTest = item.type === "exam" || item.type === "quiz";
  await notify(deps.db, ctx.userId, {
    kind: isTest ? "new_exam" : "new_item",
    title: isTest ? `New ${LABEL[item.type]}: ${item.title}` : `New ${LABEL[item.type]} added`,
    body: `${item.title}${item.dueDate ? ` · ${item.dueDate}` : ""} (${ctx.origin})`,
    link: `/tasks?focus=${created.id}`,
    groupKey: isTest ? undefined : "new_items",
  });
  return { entityId: created.id, summary: `Created ${LABEL[item.type]} "${item.title}"${item.dueDate ? ` due ${item.dueDate}` : ""}` };
}

function eventTimes(item: ExtractedItem, tz: string) {
  if (item.dueTime && item.dueDate) {
    const start = zonedToUtc(item.dueDate, item.dueTime, tz);
    return { startsAt: start, endsAt: new Date(start.getTime() + 60 * 60_000), allDay: false };
  }
  return { startsAt: zonedToUtc(item.dueDate!, "00:00", tz), endsAt: zonedToUtc(addDays(item.dueDate!, 1), "00:00", tz), allDay: true };
}

export async function createReview(
  deps: AiDeps,
  ctx: ApplyContext,
  kind: "proposal" | "conflict" | "possible_duplicate" | "clarification",
  item: ExtractedItem,
  recon: MatchSummary,
  reason: string,
  evidence: { source: string; text: string; at?: string | null; link?: string | null }[],
) {
  const title =
    kind === "conflict"
      ? `Conflicting dates: ${recon.assignmentTitle ?? item.title}`
      : kind === "possible_duplicate"
        ? `Same as "${recon.assignmentTitle}"? ${item.title}`
        : kind === "clarification"
          ? `Which class? ${item.title}`
          : `${item.title}${item.dueDate ? ` · ${item.dueDate}` : ""}`;
  // The same item from the same source never opens two pending reviews.
  const [dupe] = await deps.db
    .select({ id: reviewItems.id })
    .from(reviewItems)
    .where(and(eq(reviewItems.userId, ctx.userId), eq(reviewItems.status, "pending"), eq(reviewItems.title, title), eq(reviewItems.sourceKind, ctx.sourceKind)));
  if (dupe) return dupe.id;
  const [row] = await deps.db
    .insert(reviewItems)
    .values({
      userId: ctx.userId,
      kind,
      title,
      reason,
      sourceKind: ctx.sourceKind,
      confidence: item.confidence,
      entity: "assignment",
      entityId: recon.assignmentId ?? null,
      proposal: { item: { ...item, match: recon }, ctx },
      evidence,
    })
    .returning();
  await notify(deps.db, ctx.userId, {
    kind: kind === "conflict" ? "conflict" : "review",
    title: kind === "conflict" ? title : "Items waiting for your approval",
    body: kind === "conflict" ? recon.note ?? reason : item.title,
    link: "/inbox",
    groupKey: kind === "conflict" ? undefined : "review:pending",
  });
  return row!.id;
}

// ── The pipeline ────────────────────────────────────────────────────────────

/**
 * One reusable path for every source: normalize → relevance → classify/extract → class → dates →
 * search existing → duplicates/conflicts → decide → apply or request approval → source refs → history.
 */
export async function processIncoming(deps: AiDeps, userId: string, input: IncomingItem): Promise<ProcessResult> {
  const steps: string[] = [];
  const { tz, automation } = await loadUserSettings(deps.db, userId);
  const rules = automation.sources[input.sourceKind];
  steps.push(`normalize: ${input.kind} from ${input.sourceKind} (${input.externalId})`);
  if (rules.mode === "off") {
    steps.push("skipped: automation is off for this source");
    return { steps, relevant: false, summary: null, items: [] };
  }

  const userClasses = await deps.store.classes(userId);
  let extraction: FinalExtraction;
  if (input.kind === "feed" && input.feed) {
    extraction = await feedExtraction(deps, userId, input, userClasses, automation, tz, steps);
  } else {
    if (!deps.llm) throw new LlmUnavailableError();
    const text = (input.text ?? "").slice(0, 30_000);
    if (rules.academicOnly && !looksAcademic(`${input.subject ?? ""} ${input.from ?? ""} ${text}`, userClasses)) {
      steps.push("relevance: skipped by the academic-only filter (no class, school or coursework terms)");
      if (input.emailId) await deps.db.update(emails).set({ relevant: false, processedAt: new Date(), classification: { summary: null, filtered: true } }).where(eq(emails.id, input.emailId));
      return { steps, relevant: false, summary: null, items: [] };
    }
    const ctx = { sourceKind: input.sourceKind, text, subject: input.subject, from: input.from, sentAt: input.sentAt, tz, now: deps.now(), classes: userClasses, memory: await extractionMemory(deps.db, userId, tz) };
    const raw = await runExtraction(deps.llm, ctx);
    extraction = finalizeExtraction(raw, ctx);
    steps.push(`relevance: ${extraction.relevant ? "relevant" : "not relevant"} (${extraction.relevanceReason})`);
    steps.push(`classify+extract: ${extraction.items.length} item(s); class ${extraction.classId ?? "unknown"} (${extraction.classConfidence})`);
  }

  if (input.emailId) {
    await deps.db
      .update(emails)
      .set({ relevant: extraction.relevant, classId: extraction.classId, processedAt: new Date(), classification: { summary: extraction.summary, items: extraction.items.map((i) => ({ type: i.type, title: i.title, dueDate: i.dueDate })), announcements: extraction.announcements } })
      .where(eq(emails.id, input.emailId));
    if (extraction.relevant) await notify(deps.db, userId, { kind: "email", title: "New school email", body: input.subject ?? extraction.summary, link: `/inbox?email=${input.emailId}`, groupKey: "emails:new" });
  }

  const origin = input.kind === "email" ? `Email: ${input.subject ?? "(no subject)"}` : `Canvas: ${input.feed?.title ?? input.externalId}`;
  const evidenceText = input.kind === "email" ? (input.text ?? "").slice(0, 1500) : input.feed?.description ?? input.feed?.title ?? "";
  const outcomes: ItemOutcome[] = [];

  for (const [i, item] of extraction.items.entries()) {
    const externalId = extraction.items.length > 1 || input.kind === "email" ? `${input.externalId}#${normalize(item.title).slice(0, 60)}` : input.externalId;
    const actx: ApplyContext = { userId, tz, sourceKind: input.sourceKind, sourceId: input.sourceId, externalId, origin };
    const evidence = [{ source: origin, text: evidenceText, at: input.sentAt?.toISOString() ?? null, link: input.emailId ? `/inbox?email=${input.emailId}` : input.feed?.url ?? null }];

    if (item.type === "announcement") {
      const decision = rules.mode === "auto" && item.classId && item.confidence === "high" ? "applied" : "review";
      if (decision === "applied") {
        const r = await applyItem(deps, actx, item, { outcome: "new" });
        outcomes.push({ key: item.key, title: item.title, outcome: "new", decision, reason: "Clear announcement from a trusted source", entityId: r.entityId });
      } else {
        const reviewId = await createReview(deps, actx, "proposal", item, { outcome: "new" }, "Announcement needs your OK", evidence);
        outcomes.push({ key: item.key, title: item.title, outcome: "new", decision, reason: "Announcement needs your OK", reviewId });
      }
      continue;
    }

    const recon = await reconcile(deps.db, userId, { title: item.title, type: item.type, classId: item.classId, dueAt: item.dueAt, action: item.action, sourceKind: input.sourceKind, externalId }, tz);
    item.match = stripRecon(recon);
    steps.push(`item ${i + 1} "${item.title}": ${recon.outcome}${recon.assignmentTitle ? ` ↔ "${recon.assignmentTitle}"` : ""}`);

    const decision = decideFor(item, recon.outcome, input.sourceKind, automation, recon.existing?.source);
    if (decision.kind === "ignore") {
      outcomes.push({ key: item.key, title: item.title, outcome: recon.outcome, decision: "ignored", reason: decision.reason });
      continue;
    }
    if (decision.kind === "apply") {
      const r = await applyItem(deps, actx, item, recon);
      steps.push(`  applied: ${r.summary}`);
      outcomes.push({ key: item.key, title: item.title, outcome: recon.outcome, decision: recon.outcome === "duplicate" ? "linked" : "applied", reason: decision.reason, entityId: r.entityId });
    } else {
      const kind = recon.outcome === "conflict" ? "conflict" : recon.outcome === "possible_duplicate" ? "possible_duplicate" : !item.classId ? "clarification" : "proposal";
      const reviewId = await createReview(deps, actx, kind, item, stripRecon(recon), decision.reason, evidence);
      steps.push(`  review: ${decision.reason}`);
      outcomes.push({ key: item.key, title: item.title, outcome: recon.outcome, decision: "review", reason: decision.reason, reviewId });
    }
  }

  // Announcements listed separately by the extractor (not as items) are kept as class notes when trusted.
  if (input.kind === "email" && extraction.relevant && extraction.classId && rules.mode === "auto" && extraction.announcements.length && !extraction.items.some((i) => i.type === "announcement")) {
    await deps.store.createNote(userId, { classId: extraction.classId, title: `Announcement: ${input.subject ?? "class update"}`.slice(0, 200), body: `${extraction.announcements.join("\n")}\n\nSource: ${origin}` });
    steps.push("saved announcements to class notes");
  }
  steps.push("recorded source references and history");
  return { steps, relevant: extraction.relevant, summary: extraction.summary, items: outcomes };
}

const ACADEMIC = /\b(class|course|assignment|homework|hw|quiz|test|exam|midterm|final|essay|project|lab|due|deadline|syllabus|canvas|teacher|professor|instructor|lecture|grade|semester|unit|chapter|school|college|palomar|period)\b/i;
function looksAcademic(text: string, userClasses: { name: string; code: string | null; instructor: string | null; id: string }[]) {
  return ACADEMIC.test(text) || !!matchClass(text, userClasses).classId || /\.edu\b|k12|usd\.org|instructure\.com/i.test(text);
}

/** Canvas feed items are already structured; only the class needs resolving. */
async function feedExtraction(deps: AiDeps, userId: string, input: IncomingItem, userClasses: (typeof classes.$inferSelect)[], automation: AutomationConfig, tz: string, steps: string[]): Promise<FinalExtraction> {
  const f = input.feed!;
  let classId: string | null = null;
  if (f.courseName) {
    classId = matchClass(f.courseName, userClasses).classId;
    if (!classId && automation.sources[input.sourceKind].mode === "auto" && automation.sources[input.sourceKind].autoCreate) {
      const [existing] = await deps.db.select().from(classes).where(and(eq(classes.userId, userId), eq(classes.name, f.courseName), isNull(classes.deletedAt)));
      classId = existing?.id ?? (await deps.store.createClass(userId, { name: f.courseName.slice(0, 120) })).id;
      steps.push(`class: created "${f.courseName}" from the Canvas course name`);
    }
  }
  steps.push(`class: ${classId ?? "unknown"} (course "${f.courseName ?? "?"}")`);
  if (f.kind === "event") {
    await upsertFeedEvent(deps, userId, input, classId, tz);
    steps.push("calendar event synchronized");
    return { relevant: true, relevanceReason: "Canvas calendar event", summary: f.title, classId, classConfidence: classId ? "high" : "low", classQuestion: null, topicsCovered: [], announcements: [], questions: [], items: [] };
  }
  const due = new Date(f.startsAt);
  const dueDate = localDate(due, tz);
  const lowered = f.title.toLowerCase();
  const type = /\b(exam|test|midterm|final)\b/.test(lowered) ? "exam" : /\bquiz\b/.test(lowered) ? "quiz" : /\bproject\b/.test(lowered) ? "project" : "assignment";
  const item: ExtractedItem = {
    key: randomUUID(),
    type,
    action: "new",
    title: f.title,
    description: f.description?.slice(0, 4000) ?? null,
    classId,
    dueDate,
    dueTime: f.allDay ? null : localTime(due, tz),
    dueAt: f.allDay ? zonedToUtc(dueDate, null, tz).toISOString() : due.toISOString(),
    dueCertainty: "confirmed",
    dateEvidence: `Canvas due date ${f.allDay ? dueDate : due.toISOString()}`,
    topics: [],
    studyMaterial: [],
    followUps: [],
    requiresCalendarEntry: type === "exam" || type === "quiz",
    confidence: classId ? "high" : "medium",
    interpretation: "Imported from your Canvas calendar feed; the title, course and due date come straight from Canvas.",
    uncertainty: classId ? null : `Canvas course "${f.courseName ?? "unknown"}" didn't match one of your classes.`,
    match: { outcome: "new" },
  };
  return { relevant: true, relevanceReason: "Canvas assignment", summary: f.title, classId, classConfidence: classId ? "high" : "low", classQuestion: null, topicsCovered: [], announcements: [], questions: [], items: [item] };
}

async function upsertFeedEvent(deps: AiDeps, userId: string, input: IncomingItem, classId: string | null, tz: string) {
  const f = input.feed!;
  const [ref] = await deps.db
    .select()
    .from(sourceRefs)
    .where(and(eq(sourceRefs.userId, userId), eq(sourceRefs.sourceKind, input.sourceKind), eq(sourceRefs.externalId, f.uid), eq(sourceRefs.entity, "event")));
  const startsAt = new Date(f.startsAt);
  const endsAt = f.endsAt ? new Date(f.endsAt) : new Date(startsAt.getTime() + (f.allDay ? 86_400_000 : 3_600_000));
  const values = { title: f.title.slice(0, 200), description: f.description?.slice(0, 5000) ?? null, startsAt, endsAt, allDay: f.allDay, classId, category: "class" as const };
  const prov = { sourceKind: input.sourceKind, reason: "Canvas calendar feed" };
  let id = ref?.entityId;
  if (id && (await deps.store.event(userId, id))) {
    const ev = (await deps.store.event(userId, id))!;
    if (ev.startsAt.getTime() !== startsAt.getTime() || ev.endsAt.getTime() !== endsAt.getTime() || ev.title !== values.title) await deps.store.updateEvent(userId, id, values, prov);
  } else if (!ref) {
    id = (await deps.store.createEvent(userId, values, prov)).id;
  } else return; // deleted by the user: don't resurrect it
  await deps.store.linkSource(userId, { sourceKind: input.sourceKind, sourceId: input.sourceId, externalId: f.uid, entity: "event", entityId: id!, snapshot: { startsAt: f.startsAt, title: f.title, tz } });
}
