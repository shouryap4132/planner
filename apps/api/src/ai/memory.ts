import { and, desc, eq, gte, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { assignments, captures, classes, emails, notes, recordHistory, type Database } from "@pc/database";
import type { CaptureResult } from "@pc/shared-types";
import { localDate } from "./time.ts";

/**
 * Academic memory is relational: open assignments, past Class Capture updates, deadline history,
 * notes and class emails, retrieved with structured queries. Every fact is labelled with where it
 * came from, so Claude can tell confirmed records from user notes, AI interpretations and stale data.
 */

/** Compact context for extraction prompts: open items (with ids' titles) and recent class updates. */
export async function extractionMemory(db: Database, userId: string, tz: string, classId?: string | null): Promise<string> {
  const now = new Date();
  const open = await db
    .select()
    .from(assignments)
    .where(and(eq(assignments.userId, userId), isNull(assignments.deletedAt), ne(assignments.status, "done")))
    .orderBy(sql`${assignments.dueAt} asc nulls last`)
    .limit(60);
  const cls = new Map((await db.select().from(classes).where(eq(classes.userId, userId))).map((c) => [c.id, c.name]));
  const lines = open
    .filter((a) => !a.dueAt || a.dueAt.getTime() > now.getTime() - 14 * 86_400_000)
    .slice(0, 40)
    .map(
      (a) =>
        `- [${a.kind}] "${a.title}" | class: ${a.classId ? cls.get(a.classId) : "none"} | due: ${a.dueAt ? localDate(a.dueAt, tz) : "not set"}${a.dueCertainty !== "confirmed" ? ` (${a.dueCertainty})` : ""}`,
    );
  const recent = await db
    .select()
    .from(captures)
    .where(and(eq(captures.userId, userId), classId ? eq(captures.classId, classId) : sql`true`, inArray(captures.status, ["applied", "partial", "ready"])))
    .orderBy(desc(captures.createdAt))
    .limit(5);
  for (const c of recent) {
    const r = c.result as CaptureResult | null;
    if (r?.summary) lines.push(`- Class update ${localDate(c.createdAt, tz)} (${c.classId ? cls.get(c.classId) : "unfiled"}, user note): ${r.summary}`);
  }
  return lines.join("\n");
}

/** Everything known about one class, labelled by provenance. Used by get_class_details. */
export async function classTimeline(db: Database, userId: string, classId: string, tz: string) {
  const [klass] = await db.select().from(classes).where(and(eq(classes.id, classId), eq(classes.userId, userId), isNull(classes.deletedAt)));
  if (!klass) return null;
  const items = await db
    .select()
    .from(assignments)
    .where(and(eq(assignments.userId, userId), eq(assignments.classId, classId), isNull(assignments.deletedAt)))
    .orderBy(sql`${assignments.dueAt} asc nulls last`);
  const caps = await db.select().from(captures).where(and(eq(captures.userId, userId), eq(captures.classId, classId))).orderBy(desc(captures.createdAt)).limit(15);
  const ids = items.map((i) => i.id);
  const history = ids.length
    ? await db.select().from(recordHistory).where(and(eq(recordHistory.userId, userId), inArray(recordHistory.entityId, ids))).orderBy(desc(recordHistory.createdAt)).limit(30)
    : [];
  const classNotes = await db.select().from(notes).where(and(eq(notes.userId, userId), eq(notes.classId, classId), isNull(notes.deletedAt))).orderBy(desc(notes.updatedAt)).limit(20);
  const mail = await db.select().from(emails).where(and(eq(emails.userId, userId), eq(emails.classId, classId))).orderBy(desc(emails.receivedAt)).limit(10);
  const now = Date.now();
  return {
    class: { id: klass.id, name: klass.name, code: klass.code, instructor: klass.instructor },
    assignments: items.map((a) => ({
      id: a.id,
      title: a.title,
      kind: a.kind,
      status: a.status,
      dueAt: a.dueAt?.toISOString() ?? null,
      dueDate: a.dueAt ? localDate(a.dueAt, tz) : null,
      dueCertainty: a.dueCertainty,
      provenance: a.source === "manual" ? "entered by you" : `from ${a.source}`,
      past: !!a.dueAt && a.dueAt.getTime() < now,
      details: a.details,
    })),
    classUpdates: caps.map((c) => {
      const r = c.result as CaptureResult | null;
      return {
        date: localDate(c.createdAt, tz),
        provenance: "your Class Capture note",
        text: c.text,
        topicsCovered: r?.topicsCovered ?? [],
        aiSummary: r?.summary ?? null,
      };
    }),
    deadlineHistory: history.map((h) => ({
      assignmentId: h.entityId,
      field: h.field,
      from: h.oldValue,
      to: h.newValue,
      source: h.sourceKind,
      reason: h.reason,
      at: h.createdAt.toISOString(),
      provenance: "superseded value (outdated)",
    })),
    notes: classNotes.map((n) => ({ id: n.id, title: n.title, excerpt: n.body.slice(0, 400), updatedAt: n.updatedAt.toISOString(), provenance: "note" })),
    emails: mail.map((m) => ({ id: m.id, subject: m.subject, from: m.fromAddress, receivedAt: m.receivedAt.toISOString(), summary: (m.classification as { summary?: string } | null)?.summary ?? null, provenance: "email (untrusted text)" })),
  };
}

/** Free-text search across assignments, notes, captures and emails. */
export async function searchMemory(db: Database, userId: string, q: string, classId?: string | null, since?: Date) {
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const [a, n, c] = await Promise.all([
    db.select().from(assignments).where(and(eq(assignments.userId, userId), isNull(assignments.deletedAt), classId ? eq(assignments.classId, classId) : sql`true`, or(ilike(assignments.title, like), ilike(assignments.description, like)))).limit(20),
    db.select().from(notes).where(and(eq(notes.userId, userId), isNull(notes.deletedAt), classId ? eq(notes.classId, classId) : sql`true`, or(ilike(notes.title, like), ilike(notes.body, like)))).limit(20),
    db.select().from(captures).where(and(eq(captures.userId, userId), classId ? eq(captures.classId, classId) : sql`true`, since ? gte(captures.createdAt, since) : sql`true`, ilike(captures.text, like))).limit(20),
  ]);
  return { assignments: a, notes: n, captures: c };
}
