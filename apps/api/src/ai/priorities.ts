import { and, eq, gte, isNull, lte, ne, sql } from "drizzle-orm";
import { assignments, calendarEvents, type Database } from "@pc/database";
import type { AssignmentKind, PriorityItemDTO, StudySessionProposal } from "@pc/shared-types";
import { addDays, dayBounds, localDate, zonedToUtc } from "./time.ts";

const KIND_WEIGHT: Partial<Record<AssignmentKind, number>> = { exam: 1.6, project: 1.35, quiz: 1.25 };
/** Assessments that need preparation days ahead, not just the night before. */
const PREP_KINDS = new Set<AssignmentKind>(["exam", "project", "quiz"]);

/**
 * Ranks open work using only stored facts: due date, kind, the user's priority, certainty, and how
 * crowded the surrounding days are. Difficulty and effort are never guessed.
 */
export async function prioritize(db: Database, userId: string, now: Date, tz: string) {
  const horizon = new Date(now.getTime() + 21 * 86_400_000);
  const open = await db
    .select()
    .from(assignments)
    .where(and(eq(assignments.userId, userId), isNull(assignments.deletedAt), ne(assignments.status, "done"), lte(assignments.dueAt, horizon)))
    .orderBy(sql`${assignments.dueAt} asc nulls last`);

  const perDay = new Map<string, number>();
  for (const a of open) if (a.dueAt) perDay.set(localDate(a.dueAt, tz), (perDay.get(localDate(a.dueAt, tz)) ?? 0) + 1);

  const items: PriorityItemDTO[] = open
    .filter((a) => a.dueAt)
    .map((a) => {
      const hours = (a.dueAt!.getTime() - now.getTime()) / 3_600_000;
      const kind = a.kind as AssignmentKind;
      const reasons: string[] = [];
      let score = hours <= 0 ? 100 : 60 * Math.exp(-hours / 72);
      if (hours <= 0) reasons.push("Overdue");
      else if (hours <= 24) reasons.push("Due within 24 hours");
      else if (hours <= 72) reasons.push(`Due in ${Math.ceil(hours / 24)} days`);
      score *= KIND_WEIGHT[kind] ?? 1;
      if (KIND_WEIGHT[kind]) reasons.push(`${kind[0]!.toUpperCase()}${kind.slice(1)} (counts more)`);
      if (a.priority === "high") (score *= 1.3), reasons.push("You marked it high priority");
      if (a.priority === "low") score *= 0.7;
      if (a.status === "in_progress") reasons.push("Already started");
      if (a.dueCertainty !== "confirmed") reasons.push("Date not confirmed yet");
      const crowd = perDay.get(localDate(a.dueAt!, tz)) ?? 0;
      if (crowd >= 3) (score *= 1.1), reasons.push(`${crowd} things due that day`);
      const bucket: PriorityItemDTO["bucket"] =
        hours <= 24 ? "urgent" : hours <= 72 ? "soon" : PREP_KINDS.has(kind) && hours <= 14 * 24 ? "prepare" : "later";
      return { assignmentId: a.id, title: a.title, classId: a.classId, kind, dueAt: a.dueAt!.toISOString(), score: Math.round(score * 10) / 10, reasons, bucket };
    })
    .sort((x, y) => y.score - x.score);

  const overloadedDays = [...perDay.entries()].filter(([, n]) => n >= 3).map(([date, count]) => ({ date, count })).sort((a, b) => a.date.localeCompare(b.date));
  const undated = open.length - items.length;
  return { items, overloadedDays, undated };
}

/**
 * Proposes study sessions before upcoming exams and projects in free time (15:00–21:00 local),
 * never overlapping existing events. Proposals only: nothing is added without the user's OK
 * (unless automatic scheduling is explicitly enabled).
 */
export async function proposeStudySessions(db: Database, userId: string, now: Date, tz: string, items: PriorityItemDTO[]): Promise<StudySessionProposal[]> {
  const targets = items.filter((i) => (i.kind === "exam" || i.kind === "project") && i.dueAt && new Date(i.dueAt).getTime() - now.getTime() > 36 * 3_600_000).slice(0, 4);
  if (!targets.length) return [];
  const today = localDate(now, tz);
  const end = new Date(now.getTime() + 15 * 86_400_000);
  const busy = await db
    .select({ s: calendarEvents.startsAt, e: calendarEvents.endsAt, allDay: calendarEvents.allDay })
    .from(calendarEvents)
    .where(and(eq(calendarEvents.userId, userId), isNull(calendarEvents.deletedAt), gte(calendarEvents.endsAt, now), lte(calendarEvents.startsAt, end)));
  const taken: { s: number; e: number }[] = busy.filter((b) => !b.allDay).map((b) => ({ s: b.s.getTime(), e: b.e.getTime() }));
  const out: StudySessionProposal[] = [];
  for (const t of targets) {
    const dueDay = localDate(new Date(t.dueAt!), tz);
    let placed = 0;
    // Up to two 60-minute sessions on the days before, closest first.
    for (let back = 1; back <= 6 && placed < 2; back++) {
      const day = addDays(dueDay, -back);
      if (day < today) break;
      for (const hh of ["16:00", "17:30", "19:00", "15:00", "20:00"]) {
        const s = zonedToUtc(day, hh, tz).getTime();
        const e = s + 60 * 60_000;
        if (s < now.getTime() + 30 * 60_000) continue;
        if (taken.some((x) => x.s < e && s < x.e)) continue;
        taken.push({ s, e });
        out.push({
          title: `Study: ${t.title}`,
          classId: t.classId,
          assignmentId: t.assignmentId,
          startsAt: new Date(s).toISOString(),
          endsAt: new Date(e).toISOString(),
          reason: `${t.kind === "exam" ? "Exam" : "Project"} on ${dueDay}; ${back} day${back > 1 ? "s" : ""} before, in free time`,
        });
        placed++;
        break;
      }
    }
  }
  return out;
}

/** Free slots of at least `minutes` within [from, to], between 08:00 and 22:00 local. */
export async function freeSlots(db: Database, userId: string, from: Date, to: Date, minutes: number, tz: string) {
  const evs = await db
    .select({ s: calendarEvents.startsAt, e: calendarEvents.endsAt, allDay: calendarEvents.allDay })
    .from(calendarEvents)
    .where(and(eq(calendarEvents.userId, userId), isNull(calendarEvents.deletedAt), gte(calendarEvents.endsAt, from), lte(calendarEvents.startsAt, to)));
  const busy = evs.filter((e) => !e.allDay).map((e) => ({ s: e.s.getTime(), e: e.e.getTime() })).sort((a, b) => a.s - b.s);
  const slots: { startsAt: string; endsAt: string }[] = [];
  for (let day = localDate(from, tz); day <= localDate(to, tz) && slots.length < 20; day = addDays(day, 1)) {
    let cursor = Math.max(zonedToUtc(day, "08:00", tz).getTime(), from.getTime());
    const dayEnd = Math.min(zonedToUtc(day, "22:00", tz).getTime(), to.getTime());
    for (const b of busy) {
      if (b.e <= cursor || b.s >= dayEnd) continue;
      if (b.s - cursor >= minutes * 60_000) slots.push({ startsAt: new Date(cursor).toISOString(), endsAt: new Date(b.s).toISOString() });
      cursor = Math.max(cursor, b.e);
    }
    if (dayEnd - cursor >= minutes * 60_000) slots.push({ startsAt: new Date(cursor).toISOString(), endsAt: new Date(dayEnd).toISOString() });
  }
  return slots;
}

/** Overlapping timed events in a range. */
export async function overlappingEvents(db: Database, userId: string, from: Date, to: Date) {
  const evs = await db
    .select()
    .from(calendarEvents)
    .where(and(eq(calendarEvents.userId, userId), isNull(calendarEvents.deletedAt), eq(calendarEvents.allDay, false), gte(calendarEvents.endsAt, from), lte(calendarEvents.startsAt, to)))
    .orderBy(calendarEvents.startsAt);
  const out: { a: { id: string; title: string }; b: { id: string; title: string }; at: string }[] = [];
  for (let i = 0; i < evs.length; i++)
    for (let j = i + 1; j < evs.length && evs[j]!.startsAt < evs[i]!.endsAt; j++)
      out.push({ a: { id: evs[i]!.id, title: evs[i]!.title }, b: { id: evs[j]!.id, title: evs[j]!.title }, at: evs[j]!.startsAt.toISOString() });
  return out;
}

export { dayBounds };
