/**
 * Domain constants and API data-transfer types shared by the API, web, and desktop apps.
 * Input validation lives in @pc/validation; persistence in @pc/database.
 */

export const THEME_PREFERENCES = ["system", "light", "dark"] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];
export type ResolvedTheme = "light" | "dark";

export const ASSIGNMENT_STATUSES = ["todo", "in_progress", "done"] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number];

export const ASSIGNMENT_KINDS = ["assignment", "exam", "quiz", "project", "reading", "other"] as const;
export type AssignmentKind = (typeof ASSIGNMENT_KINDS)[number];

export const PRIORITIES = ["low", "normal", "high"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const EVENT_CATEGORIES = ["class", "study", "exam", "personal", "work", "other"] as const;
export type EventCategory = (typeof EVENT_CATEGORIES)[number];

/** Where a record originated. "manual" = created by the user in this app. */
export const SOURCE_KINDS = [
  "manual",
  "class_capture",
  "gmail_main",
  "gmail_school",
  "palomar_email",
  "canvas_ics",
  "canvas_api",
  "google_calendar",
] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const CONFIDENCE_LEVELS = ["high", "medium", "low"] as const;
export type ConfidenceLevel = (typeof CONFIDENCE_LEVELS)[number];

/** Entities that participate in cross-device synchronization. */
export const SYNC_ENTITIES = ["class", "assignment", "event", "note", "preferences"] as const;
export type SyncEntity = (typeof SYNC_ENTITIES)[number];

export interface UserDTO {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
}

export interface PreferencesDTO {
  theme: ThemePreference;
  timezone: string;
  weekStartsOn: 0 | 1;
  version: number;
  updatedAt: string;
}

interface SyncedRecord {
  id: string;
  /** Monotonic per-record version used for optimistic concurrency. */
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ClassDTO extends SyncedRecord {
  name: string;
  code: string | null;
  instructor: string | null;
  location: string | null;
  color: string;
  archived: boolean;
}

export interface AssignmentDTO extends SyncedRecord {
  classId: string | null;
  title: string;
  description: string | null;
  kind: AssignmentKind;
  status: AssignmentStatus;
  priority: Priority;
  dueAt: string | null;
  completedAt: string | null;
  source: SourceKind;
}

export interface CalendarEventDTO extends SyncedRecord {
  classId: string | null;
  title: string;
  description: string | null;
  location: string | null;
  category: EventCategory;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  source: SourceKind;
}

export interface NoteDTO extends SyncedRecord {
  classId: string | null;
  title: string;
  body: string;
}

export interface ChangeDTO {
  seq: number;
  entity: SyncEntity;
  entityId: string;
  op: "upsert" | "delete";
  /** Device/session that made the change, so a client can ignore its own echoes. */
  originClientId: string | null;
  at: string;
}

export interface ChangesResponse {
  changes: ChangeDTO[];
  latestSeq: number;
}

export interface ConflictResponse<T> {
  error: "version_conflict";
  message: string;
  current: T;
}

/** A queued offline change the server would not accept as-is; it waits for the user's decision. */
export interface OfflineIssue {
  opId: number;
  kind: "conflict" | "failed";
  entity: string;
  entityId: string;
  /** Human label for the record (title or name). */
  label: string;
  message: string;
  /** The user's queued change. */
  mine: Record<string, unknown>;
  /** The server's current record, for conflicts. */
  current: Record<string, unknown> | null;
  /** How many queued changes to this record (including this one) a discard would remove. */
  queuedForRecord: number;
}

export interface OfflineState {
  online: boolean;
  /** Changes waiting to be sent. */
  pending: number;
  syncing: boolean;
  issues: OfflineIssue[];
  lastSyncedAt: string | null;
}

export interface ApiErrorBody {
  error: string;
  message: string;
  details?: unknown;
}
