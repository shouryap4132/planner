import { asc, gte, lte, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { assignments, calendarEvents, classes, notes, type Database } from "@pc/database";
import type {
  AssignmentDetails,
  AssignmentDTO,
  AssignmentKind,
  AssignmentStatus,
  CalendarEventDTO,
  ClassDTO,
  DueCertainty,
  EventCategory,
  NoteDTO,
  Priority,
  SourceKind,
} from "@pc/shared-types";
import {
  assignmentCreate,
  assignmentPatch,
  classCreate,
  classPatch,
  eventCreate,
  eventPatch,
  noteCreate,
  notePatch,
  rangeQuery,
} from "@pc/validation";
import { registerResource } from "../lib/resource.ts";
import { parse } from "../lib/validate.ts";

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const meta = (r: { id: string; version: number; createdAt: Date; updatedAt: Date }) => ({
  id: r.id,
  version: r.version,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

export const classToDTO = (r: typeof classes.$inferSelect): ClassDTO => ({
  ...meta(r),
  name: r.name,
  code: r.code,
  instructor: r.instructor,
  location: r.location,
  color: r.color,
  archived: r.archived,
});

export const assignmentToDTO = (r: typeof assignments.$inferSelect): AssignmentDTO => ({
  ...meta(r),
  classId: r.classId,
  title: r.title,
  description: r.description,
  kind: r.kind as AssignmentKind,
  status: r.status as AssignmentStatus,
  priority: r.priority as Priority,
  dueAt: iso(r.dueAt),
  dueCertainty: r.dueCertainty as DueCertainty,
  details: (r.details ?? {}) as AssignmentDetails,
  completedAt: iso(r.completedAt),
  source: r.source as SourceKind,
});

export const eventToDTO = (r: typeof calendarEvents.$inferSelect): CalendarEventDTO => ({
  ...meta(r),
  classId: r.classId,
  title: r.title,
  description: r.description,
  location: r.location,
  category: r.category as EventCategory,
  startsAt: r.startsAt.toISOString(),
  endsAt: r.endsAt.toISOString(),
  allDay: r.allDay,
  source: r.source as SourceKind,
});

export const noteToDTO = (r: typeof notes.$inferSelect): NoteDTO => ({
  ...meta(r),
  classId: r.classId,
  title: r.title,
  body: r.body,
});

export function registerEntityRoutes(app: FastifyInstance, db: Database) {
  registerResource(app, db, {
    prefix: "/v1/classes",
    entity: "class",
    label: "Class",
    table: classes,
    toDTO: classToDTO,
    createSchema: classCreate,
    patchSchema: classPatch,
    orderBy: (t) => [asc(t.name)],
  });

  registerResource(app, db, {
    prefix: "/v1/assignments",
    entity: "assignment",
    label: "Assignment",
    table: assignments,
    toDTO: assignmentToDTO,
    createSchema: assignmentCreate,
    patchSchema: assignmentPatch,
    orderBy: (t) => [asc(t.dueAt), asc(t.createdAt)],
    // completedAt is server-controlled and always consistent with status.
    transform: (values, existing) => {
      const out = { ...values };
      if ("status" in values) out.completedAt = values.status === "done" ? new Date() : null;
      // A date the user sets by hand is a confirmed date unless they say otherwise.
      if (!("dueCertainty" in values) && ("dueAt" in values || existing === null)) out.dueCertainty = values.dueAt ? "confirmed" : "unknown";
      return out;
    },
  });

  registerResource(app, db, {
    prefix: "/v1/events",
    entity: "event",
    label: "Event",
    table: calendarEvents,
    toDTO: eventToDTO,
    createSchema: eventCreate,
    patchSchema: eventPatch,
    orderBy: (t) => [asc(t.startsAt)],
    listFilters: (query, t) => {
      const { from, to } = parse(rangeQuery, query);
      const f: SQL[] = [];
      // Overlap test: event intersects [from, to].
      if (from) f.push(gte(t.endsAt, new Date(from)));
      if (to) f.push(lte(t.startsAt, new Date(to)));
      return f;
    },
  });

  registerResource(app, db, {
    prefix: "/v1/notes",
    entity: "note",
    label: "Note",
    table: notes,
    toDTO: noteToDTO,
    createSchema: noteCreate,
    patchSchema: notePatch,
    orderBy: (t) => [asc(t.updatedAt)],
  });
}
