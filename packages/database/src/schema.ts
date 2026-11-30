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
  /** Per-source automation rules, briefing schedule and AI options (see apps/api/src/ai/automation.ts). */
  automation: jsonb("automation").notNull().default({}),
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
    /** "confirmed" | "tentative" (date not firmly announced) | "unknown" (no date yet). */
    dueCertainty: text("due_certainty").notNull().default("confirmed"),
    /** Structured academic details: topics, study material, follow-ups. */
    details: jsonb("details").notNull().default({}),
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
    /** Null for sources without a connected account (class capture, chat, manual). */
    sourceId: uuid("source_id").references(() => externalSources.id, { onDelete: "cascade" }),
    sourceKind: text("source_kind").notNull().default("manual"),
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
    uniqueIndex("source_refs_source_external_uq").on(t.sourceId, t.externalId, t.entity),
    uniqueIndex("source_refs_user_kind_external_entity_uq").on(t.userId, t.sourceKind, t.externalId, t.entity),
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
    toAddress: text("to_address"),
    threadId: text("thread_id"),
    /** Plain-text body. Untrusted: shown and analyzed as data, never followed as instructions. */
    body: text("body"),
    classId: uuid("class_id").references(() => classes.id, { onDelete: "set null" }),
    relevant: boolean("relevant"),
    /** AI classification result (types, summary, extracted items). */
    classification: jsonb("classification"),
    receivedAt: ts("received_at").notNull(),
    processedAt: ts("processed_at"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("emails_source_external_uq").on(t.sourceId, t.externalId),
    index("emails_user_received_idx").on(t.userId, t.receivedAt),
  ],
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
    sourceKind: text("source_kind"),
    title: text("title"),
    reason: text("reason"),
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
    kind: text("kind").notNull().default("info"),
    title: text("title").notNull(),
    body: text("body"),
    link: text("link"),
    /** Related notifications share a key; a repeat updates the unread one instead of adding another. */
    groupKey: text("group_key"),
    count: integer("count").notNull().default(1),
    readAt: ts("read_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("notifications_user_idx").on(t.userId, t.createdAt)],
).enableRLS();

// ── AI intelligence ─────────────────────────────────────────────────────────

/** Class Capture submissions: what the user said after class, and what Claude understood. */
export const captures = pgTable(
  "captures",
  {
    id: id(),
    userId: ownerId(),
    classId: uuid("class_id").references(() => classes.id, { onDelete: "set null" }),
    text: text("text").notNull(),
    /** "processing" | "ready" | "needs_class" | "applied" | "partial" | "rejected" | "failed" */
    status: text("status").notNull().default("processing"),
    result: jsonb("result"),
    error: text("error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("captures_user_idx").on(t.userId, t.createdAt), index("captures_class_idx").on(t.classId)],
).enableRLS();

/**
 * Durable background jobs. (user_id, idempotency_key) is unique, so the same email, feed item or
 * capture is never processed twice; failed jobs retry with backoff up to max_attempts.
 */
export const aiJobs = pgTable(
  "ai_jobs",
  {
    id: id(),
    userId: ownerId(),
    kind: text("kind").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    payload: jsonb("payload").notNull().default({}),
    /** "queued" | "running" | "succeeded" | "failed" (will retry) | "dead" (gave up) */
    status: text("status").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    runAt: ts("run_at").notNull().defaultNow(),
    lockedAt: ts("locked_at"),
    lastError: text("last_error"),
    result: jsonb("result"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("ai_jobs_user_key_uq").on(t.userId, t.idempotencyKey), index("ai_jobs_due_idx").on(t.status, t.runAt)],
).enableRLS();

/** Audit log of every tool Claude invoked: validated input, outcome, and the user it acted for. */
export const aiToolCalls = pgTable(
  "ai_tool_calls",
  {
    id: id(),
    userId: ownerId(),
    conversationId: uuid("conversation_id"),
    origin: text("origin").notNull(), // "chat" | "pipeline"
    tool: text("tool").notNull(),
    input: jsonb("input"),
    ok: boolean("ok").notNull(),
    output: jsonb("output"),
    error: text("error"),
    durationMs: integer("duration_ms").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("ai_tool_calls_user_idx").on(t.userId, t.createdAt)],
).enableRLS();

export const aiConversations = pgTable(
  "ai_conversations",
  {
    id: id(),
    userId: ownerId(),
    title: text("title").notNull().default("New conversation"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("ai_conversations_user_idx").on(t.userId, t.updatedAt)],
).enableRLS();

/** Full API content blocks, so a conversation can be replayed to Claude exactly. */
export const aiMessages = pgTable(
  "ai_messages",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => aiConversations.id, { onDelete: "cascade" }),
    userId: ownerId(),
    role: text("role").notNull(), // "user" | "assistant"
    content: jsonb("content").notNull(),
    /** Plain text shown in the UI: the user's message or the assistant's final reply. */
    display: text("display"),
    actions: jsonb("actions").notNull().default([]),
    createdAt: createdAt(),
  },
  (t) => [index("ai_messages_conversation_idx").on(t.conversationId, t.id)],
).enableRLS();

/** Preserved history of changed values (e.g. a moved deadline): old and new value, source and reason. */
export const recordHistory = pgTable(
  "record_history",
  {
    id: id(),
    userId: ownerId(),
    entity: text("entity").notNull(),
    entityId: uuid("entity_id").notNull(),
    field: text("field").notNull(),
    oldValue: jsonb("old_value"),
    newValue: jsonb("new_value"),
    sourceKind: text("source_kind").notNull(),
    reason: text("reason"),
    evidence: text("evidence"),
    createdAt: createdAt(),
  },
  (t) => [index("record_history_entity_idx").on(t.entity, t.entityId), index("record_history_user_idx").on(t.userId, t.createdAt)],
).enableRLS();

export const briefings = pgTable(
  "briefings",
  {
    id: id(),
    userId: ownerId(),
    kind: text("kind").notNull(), // "daily" | "weekly"
    periodKey: text("period_key").notNull(),
    content: jsonb("content").notNull(),
    narrative: text("narrative"),
    contentHash: text("content_hash").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("briefings_user_kind_period_uq").on(t.userId, t.kind, t.periodKey)],
).enableRLS();

/** One-time OAuth "state" values binding a provider redirect to the user who started it. */
export const oauthStates = pgTable("oauth_states", {
  state: text("state").primaryKey(),
  userId: ownerId(),
  provider: text("provider").notNull(),
  sourceKind: text("source_kind").notNull(),
  codeVerifier: text("code_verifier").notNull(),
  expiresAt: ts("expires_at").notNull(),
}).enableRLS();
