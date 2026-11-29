import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/*
 * Every table has row-level security enabled with no policies. The API connects as the table owner,
 * which bypasses RLS, so it is unaffected; Supabase's auto-generated REST/GraphQL APIs (anon and
 * authenticated roles) get no rows. Migration 0001 also revokes those roles' table privileges.
 * New tables must call .enableRLS() too (enforced by a test).
 */
const id = () => uuid("id").primaryKey().default(sql`gen_random_uuid()`);
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow();
const ownerId = () =>
  uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" });

// ── Identity ────────────────────────────────────────────────────────────────

export const users = pgTable("users", {
  id: id(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  displayName: text("display_name").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}).enableRLS();

/** Opaque session tokens. Only a SHA-256 hash of the token is stored. */
export const sessions = pgTable(
  "sessions",
  {
    id: id(),
    userId: ownerId(),
    tokenHash: text("token_hash").notNull().unique(),
    clientKind: text("client_kind").notNull(), // "web" | "desktop"
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    expiresAt: ts("expires_at").notNull(),
    revokedAt: ts("revoked_at"),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
).enableRLS();

export const userPreferences = pgTable("user_preferences", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  theme: text("theme").notNull().default("system"),
  timezone: text("timezone").notNull().default("America/Los_Angeles"),
  weekStartsOn: smallint("week_starts_on").notNull().default(0),
  version: integer("version").notNull().default(1),
  updatedAt: updatedAt(),
}).enableRLS();

// ── Academic core ───────────────────────────────────────────────────────────

export const classes = pgTable(
  "classes",
  {
    id: id(),
    userId: ownerId(),
    name: text("name").notNull(),
    code: text("code"),
    instructor: text("instructor"),
    location: text("location"),
    color: text("color").notNull().default("#5B8DEF"),
    archived: boolean("archived").notNull().default(false),
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: ts("deleted_at"),
  },
  (t) => [index("classes_user_idx").on(t.userId)],
).enableRLS();

/** Assignments, exams, quizzes, projects — anything with a due date. */
export const assignments = pgTable(
  "assignments",
  {
    id: id(),
    userId: ownerId(),
    classId: uuid("class_id").references(() => classes.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    description: text("description"),
    kind: text("kind").notNull().default("assignment"),
    status: text("status").notNull().default("todo"),
    priority: text("priority").notNull().default("normal"),
    dueAt: ts("due_at"),
    completedAt: ts("completed_at"),
    source: text("source").notNull().default("manual"),
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: ts("deleted_at"),
  },
  (t) => [index("assignments_user_due_idx").on(t.userId, t.dueAt)],
).enableRLS();

/** The canonical calendar. External calendars map onto this via source_refs. */
export const calendarEvents = pgTable(
  "calendar_events",
  {
    id: id(),
    userId: ownerId(),
    classId: uuid("class_id").references(() => classes.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    description: text("description"),
    location: text("location"),
    category: text("category").notNull().default("other"),
    startsAt: ts("starts_at").notNull(),
    endsAt: ts("ends_at").notNull(),
    allDay: boolean("all_day").notNull().default(false),
    source: text("source").notNull().default("manual"),
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: ts("deleted_at"),
  },
  (t) => [index("events_user_start_idx").on(t.userId, t.startsAt)],
).enableRLS();

export const notes = pgTable(
  "notes",
  {
    id: id(),
    userId: ownerId(),
    classId: uuid("class_id").references(() => classes.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: ts("deleted_at"),
  },
  (t) => [index("notes_user_idx").on(t.userId)],
).enableRLS();

// ── Synchronization ─────────────────────────────────────────────────────────

/** Append-only per-user change feed. Clients pull `seq > since` after reconnecting. */
export const changeLog = pgTable(
  "change_log",
  {
    seq: bigserial("seq", { mode: "number" }).primaryKey(),
    userId: ownerId(),
    entity: text("entity").notNull(),
    entityId: text("entity_id").notNull(),
    op: text("op").notNull(), // "upsert" | "delete"
    originClientId: text("origin_client_id"),
    at: ts("at").notNull().defaultNow(),
  },
  (t) => [index("change_log_user_seq_idx").on(t.userId, t.seq)],
).enableRLS();

// ── Integrations (schema only until Phase 4) ────────────────────────────────

/** A connected external account or feed. Secrets are encrypted at rest (AES-256-GCM). */
export const externalSources = pgTable(
  "external_sources",
  {
    id: id(),
    userId: ownerId(),
    kind: text("kind").notNull(), // SourceKind
    label: text("label").notNull(),
    status: text("status").notNull().default("disconnected"),
    trusted: boolean("trusted").notNull().default(false),
    encryptedCredentials: text("encrypted_credentials"),
    settings: jsonb("settings").notNull().default({}),
    syncCursor: text("sync_cursor"),
    lastSyncedAt: ts("last_synced_at"),
    lastError: text("last_error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("external_sources_user_idx").on(t.userId)],
).enableRLS();

/**
 * Links one canonical record to the external item(s) it came from.
 * The unique index on (source_id, external_id) is what prevents duplicate imports.
 */
export const sourceRefs = pgTable(
  "source_refs",
  {
    id: id(),
    userId: ownerId(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => externalSources.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    entity: text("entity").notNull(),
    entityId: uuid("entity_id").notNull(),
    externalEtag: text("external_etag"),
    externalUpdatedAt: ts("external_updated_at"),
    rawSnapshot: jsonb("raw_snapshot"),
    lastSyncedVersion: integer("last_synced_version"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("source_refs_source_external_uq").on(t.sourceId, t.externalId),
    index("source_refs_entity_idx").on(t.entity, t.entityId),
  ],
).enableRLS();

export const syncRuns = pgTable(
  "sync_runs",
  {
    id: id(),
    userId: ownerId(),
    sourceId: uuid("source_id").references(() => externalSources.id, { onDelete: "cascade" }),
    trigger: text("trigger").notNull(), // "manual" | "scheduled"
    status: text("status").notNull(), // "running" | "succeeded" | "failed"
    stats: jsonb("stats").notNull().default({}),
    error: text("error"),
    startedAt: ts("started_at").notNull().defaultNow(),
    finishedAt: ts("finished_at"),
  },
  (t) => [index("sync_runs_user_idx").on(t.userId, t.startedAt)],
).enableRLS();

/** Normalized inbound email (body stored as untrusted text, never executed as instructions). */
export const emails = pgTable(
  "emails",
  {
    id: id(),
    userId: ownerId(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => externalSources.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    fromAddress: text("from_address").notNull(),
    subject: text("subject").notNull(),
    snippet: text("snippet"),
    receivedAt: ts("received_at").notNull(),
    processedAt: ts("processed_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("emails_source_external_uq").on(t.sourceId, t.externalId)],
).enableRLS();

// ── Automation (schema only until Phase 3/5) ────────────────────────────────

export const automationRules = pgTable(
  "automation_rules",
  {
    id: id(),
    userId: ownerId(),
    sourceKind: text("source_kind"), // null = any source
    category: text("category"), // null = any category
    action: text("action").notNull(), // "create" | "update" | "complete" | "reschedule"
    /** Minimum confidence at which this action auto-applies; null = always require review. */
    autoApplyAt: text("auto_apply_at"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("automation_rules_user_idx").on(t.userId)],
).enableRLS();

/** Proposed changes awaiting approval, and conflicts that need a human decision. */
export const reviewItems = pgTable(
  "review_items",
  {
    id: id(),
    userId: ownerId(),
    kind: text("kind").notNull(), // "proposal" | "conflict" | "clarification"
    confidence: text("confidence"),
    entity: text("entity"),
    entityId: uuid("entity_id"),
    proposal: jsonb("proposal").notNull(),
    evidence: jsonb("evidence").notNull().default([]),
    status: text("status").notNull().default("pending"),
    createdAt: createdAt(),
    resolvedAt: ts("resolved_at"),
  },
  (t) => [index("review_items_user_status_idx").on(t.userId, t.status)],
).enableRLS();

export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    userId: ownerId(),
    title: text("title").notNull(),
    body: text("body"),
    link: text("link"),
    readAt: ts("read_at"),
    createdAt: createdAt(),
  },
  (t) => [index("notifications_user_idx").on(t.userId, t.createdAt)],
).enableRLS();
