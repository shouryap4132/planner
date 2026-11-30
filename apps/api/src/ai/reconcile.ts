import { and, eq, isNull } from "drizzle-orm";
import { assignments, classes, sourceRefs, type Database } from "@pc/database";
import type { ExtractedType, MatchSummary, SourceKind } from "@pc/shared-types";
import { titleSimilarity, tokens } from "./text.ts";
import { localDate } from "./time.ts";

type Assignment = typeof assignments.$inferSelect;

export interface Candidate {
  title: string;
  type: ExtractedType;
  classId: string | null;
  dueAt: string | null;
  action: "new" | "deadline_change" | "cancellation" | "info";
  sourceKind: SourceKind;
  /** Provider id (Canvas UID, email id + index…) when the source has one. */
  externalId?: string | null;
}

export interface Reconciled extends MatchSummary {
  existing?: Assignment;
  /** Other sources' recorded due dates for the matched record, for disagreement checks. */
  sourceDates?: { sourceKind: string; dueAt: string | null }[];
}

const KIND_GROUP: Record<string, string> = { exam: "assess", quiz: "assess", assignment: "work", reading: "work", project: "project", other: "work" };
export const STRONG = 0.62;
export const POSSIBLE = 0.42;

export function scoreMatch(c: Candidate, a: Pick<Assignment, "title" | "kind" | "classId" | "dueAt">, ignore: Set<string>, tz: string): number {
  if (c.classId && a.classId && c.classId !== a.classId) return 0;
  let score = titleSimilarity(c.title, a.title, ignore) * 0.8;
  if (KIND_GROUP[c.type] && KIND_GROUP[c.type] === KIND_GROUP[a.kind]) score += 0.1;
  if (c.dueAt && a.dueAt && localDate(new Date(c.dueAt), tz) === localDate(a.dueAt, tz)) score += 0.15;
  if (c.classId && a.classId === c.classId) score += 0.05;
  return Math.min(1, score);
}

const sameDay = (a: string | Date | null | undefined, b: string | Date | null | undefined, tz: string) =>
  !!a && !!b && localDate(new Date(a), tz) === localDate(new Date(b), tz);

/**
 * Decides how an incoming item relates to existing assignments:
 * - "duplicate": same assignment, nothing new (or no date to compare) → link the source only
 * - "deadline_change": same assignment, explicitly moved (or a date where there was none)
 * - "conflict": same assignment but the sources disagree on the date with no stated change
 * - "possible_duplicate": similar enough that a person should decide
 * - "new": nothing comparable exists
 */
export async function reconcile(db: Database, userId: string, c: Candidate, tz: string): Promise<Reconciled> {
  // 1. Exact provider identity (re-sync of a Canvas item, re-delivery of an email).
  if (c.externalId) {
    const [ref] = await db
      .select()
      .from(sourceRefs)
      .where(and(eq(sourceRefs.userId, userId), eq(sourceRefs.sourceKind, c.sourceKind), eq(sourceRefs.externalId, c.externalId), eq(sourceRefs.entity, "assignment")));
    if (ref) {
      const [a] = await db.select().from(assignments).where(and(eq(assignments.id, ref.entityId), eq(assignments.userId, userId)));
      if (!a || a.deletedAt) return { outcome: "duplicate", note: "You deleted this item before; it won't be re-imported." };
      const prev = (ref.rawSnapshot as { dueAt?: string | null } | null)?.dueAt ?? null;
      const summary = { assignmentId: a.id, assignmentTitle: a.title, currentDueAt: a.dueAt?.toISOString() ?? null, existing: a, score: 1 };
      // The same source now reports a different date than it did before: that source changed it.
      if (c.dueAt && !sameDay(c.dueAt, prev, tz) && !sameDay(c.dueAt, a.dueAt, tz)) return { ...summary, outcome: "deadline_change", note: "The source updated this date." };
      return { ...summary, outcome: "duplicate" };
    }
  }

  // 2. Fuzzy match against open records in the same class (or unfiled ones).
  const rows = await db.select().from(assignments).where(and(eq(assignments.userId, userId), isNull(assignments.deletedAt)));
  const klass = c.classId ? (await db.select().from(classes).where(eq(classes.id, c.classId)))[0] : null;
  // Class names are shared by every item in that class, so they don't count as evidence of sameness.
  const ignore = new Set(klass ? tokens(`${klass.name} ${klass.code ?? ""}`) : []);
  let best: { a: Assignment; score: number } | null = null;
  for (const a of rows) {
    const score = scoreMatch(c, a, ignore, tz);
    if (score > (best?.score ?? 0)) best = { a, score };
  }
  if (!best || best.score < POSSIBLE) return { outcome: "new" };

  const a = best.a;
  const refs = await db.select().from(sourceRefs).where(and(eq(sourceRefs.userId, userId), eq(sourceRefs.entity, "assignment"), eq(sourceRefs.entityId, a.id)));
  const sourceDates = refs.map((r) => ({ sourceKind: r.sourceKind, dueAt: (r.rawSnapshot as { dueAt?: string | null } | null)?.dueAt ?? null }));
  const base = {
    assignmentId: a.id,
    assignmentTitle: a.title,
    currentDueAt: a.dueAt?.toISOString() ?? null,
    score: Math.round(best.score * 100) / 100,
    existing: a,
    sourceDates,
  };
  if (best.score < STRONG) return { ...base, outcome: "possible_duplicate", note: `Looks similar to "${a.title}".` };
  if (!c.dueAt || sameDay(c.dueAt, a.dueAt, tz)) return { ...base, outcome: "duplicate" };
  if (!a.dueAt) return { ...base, outcome: "deadline_change", note: "Adds a date to an item that had none." };
  if (c.action === "deadline_change") return { ...base, outcome: "deadline_change", note: "The source says the date moved." };
  return { ...base, outcome: "conflict", note: `Sources disagree: ${localDate(a.dueAt, tz)} vs ${localDate(new Date(c.dueAt), tz)}.` };
}

/** Lists each source's recorded date for an assignment and whether they agree. */
export async function sourceAgreement(db: Database, userId: string, assignmentId: string, tz: string) {
  const [a] = await db.select().from(assignments).where(and(eq(assignments.id, assignmentId), eq(assignments.userId, userId)));
  if (!a) return null;
  const refs = await db.select().from(sourceRefs).where(and(eq(sourceRefs.userId, userId), eq(sourceRefs.entity, "assignment"), eq(sourceRefs.entityId, assignmentId)));
  const claims = refs.map((r) => {
    const snap = (r.rawSnapshot ?? {}) as { dueAt?: string | null; evidence?: string | null; title?: string };
    return { sourceKind: r.sourceKind, externalId: r.externalId, dueAt: snap.dueAt ?? null, evidence: snap.evidence ?? null, seenAt: r.updatedAt.toISOString() };
  });
  const days = new Set(claims.filter((c) => c.dueAt).map((c) => localDate(new Date(c.dueAt!), tz)));
  if (a.dueAt) days.add(localDate(a.dueAt, tz));
  return { assignment: { id: a.id, title: a.title, dueAt: a.dueAt?.toISOString() ?? null, dueCertainty: a.dueCertainty }, claims, agree: days.size <= 1 };
}
