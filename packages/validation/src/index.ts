import { z } from "zod";
import {
  ASSIGNMENT_KINDS,
  ASSIGNMENT_STATUSES,
  DUE_CERTAINTIES,
  EVENT_CATEGORIES,
  PRIORITIES,
  THEME_PREFERENCES,
} from "@pc/shared-types";

const isoDate = z.iso.datetime({ offset: true });
const trimmed = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Expected a #RRGGBB color");
const uuid = z.uuid();

export const registerInput = z.object({
  email: z.email().max(254).transform((e) => e.toLowerCase()),
  password: z.string().min(10, "Use at least 10 characters").max(200),
  displayName: trimmed(80),
});
export const loginInput = z.object({
  email: z.email().max(254).transform((e) => e.toLowerCase()),
  password: z.string().min(1).max(200),
  /** "web" sets an httpOnly cookie; "desktop" returns a bearer token for secure main-process storage. */
  client: z.enum(["web", "desktop"]).default("web"),
});

export const preferencesPatch = z
  .object({
    theme: z.enum(THEME_PREFERENCES),
    timezone: z.string().min(1).max(64),
    weekStartsOn: z.union([z.literal(0), z.literal(1)]),
    baseVersion: z.number().int().nonnegative(),
  })
  .partial()
  .strict();

/*
 * Each entity has one set of field definitions WITHOUT defaults. Create schemas re-declare the defaulted
 * fields; patch schemas use the plain fields. (Zod 4 applies .default() even inside .partial(), so
 * deriving a patch from a create schema would silently reset omitted fields to their defaults.)
 */
const patchOf = <T extends z.ZodRawShape>(shape: T) =>
  z.object(shape).partial().extend({ baseVersion: z.number().int().positive() }).strict();

/** Clients may choose the id (UUID) so records created offline keep a stable identity. */
const clientId = { id: uuid.optional() };

const classFields = {
  name: trimmed(120),
  code: optionalText(40),
  instructor: optionalText(120),
  location: optionalText(120),
  color: hexColor,
};
export const classCreate = z.object({ ...classFields, color: hexColor.default("#5B8DEF"), ...clientId });
export const classPatch = patchOf({ ...classFields, archived: z.boolean() });

const assignmentFields = {
  classId: uuid.nullable().optional(),
  title: trimmed(200),
  description: optionalText(5000),
  kind: z.enum(ASSIGNMENT_KINDS),
  status: z.enum(ASSIGNMENT_STATUSES),
  priority: z.enum(PRIORITIES),
  dueAt: isoDate.nullable().optional(),
  dueCertainty: z.enum(DUE_CERTAINTIES),
};
export const assignmentCreate = z.object({
  ...assignmentFields,
  kind: z.enum(ASSIGNMENT_KINDS).default("assignment"),
  status: z.enum(ASSIGNMENT_STATUSES).default("todo"),
  priority: z.enum(PRIORITIES).default("normal"),
  // The server derives certainty from whether a date was given when this is omitted.
  dueCertainty: z.enum(DUE_CERTAINTIES).optional(),
  ...clientId,
});
export const assignmentPatch = patchOf(assignmentFields);

const eventFields = {
  classId: uuid.nullable().optional(),
  title: trimmed(200),
  description: optionalText(5000),
  location: optionalText(200),
  category: z.enum(EVENT_CATEGORIES),
  startsAt: isoDate,
  endsAt: isoDate,
  allDay: z.boolean(),
};
const endsAfterStart = (v: { startsAt?: string; endsAt?: string }) =>
  !v.startsAt || !v.endsAt || new Date(v.endsAt) > new Date(v.startsAt);
export const eventCreate = z
  .object({ ...eventFields, category: z.enum(EVENT_CATEGORIES).default("other"), allDay: z.boolean().default(false), ...clientId })
  .refine(endsAfterStart, { message: "endsAt must be after startsAt", path: ["endsAt"] });
export const eventPatch = patchOf(eventFields).refine(endsAfterStart, {
  message: "endsAt must be after startsAt",
  path: ["endsAt"],
});

const noteFields = {
  classId: uuid.nullable().optional(),
  title: trimmed(200),
  body: z.string().max(100_000),
};
export const noteCreate = z.object({ ...noteFields, body: z.string().max(100_000).default(""), ...clientId });
export const notePatch = patchOf(noteFields);

export const rangeQuery = z.object({ from: isoDate.optional(), to: isoDate.optional() });
export const changesQuery = z.object({ since: z.coerce.number().int().nonnegative().default(0) });
export const idParam = z.object({ id: uuid });

export type RegisterInput = z.infer<typeof registerInput>;
export type LoginInput = z.input<typeof loginInput>;
export type PreferencesPatch = z.infer<typeof preferencesPatch>;
export type ClassCreate = z.input<typeof classCreate>;
export type ClassPatch = z.infer<typeof classPatch>;
export type AssignmentCreate = z.input<typeof assignmentCreate>;
export type AssignmentPatch = z.infer<typeof assignmentPatch>;
export type EventCreate = z.input<typeof eventCreate>;
export type EventPatch = z.infer<typeof eventPatch>;
export type NoteCreate = z.input<typeof noteCreate>;
export type NotePatch = z.infer<typeof notePatch>;

export { z };
