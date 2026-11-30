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

/** How firm a due date is. Only "confirmed" dates are treated as real deadlines. */
export const DUE_CERTAINTIES = ["confirmed", "tentative", "unknown"] as const;
export type DueCertainty = (typeof DUE_CERTAINTIES)[number];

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
  dueCertainty: DueCertainty;
  /** Topics, study material and follow-ups extracted from sources. */
  details: AssignmentDetails;
  completedAt: string | null;
  source: SourceKind;
}

export interface AssignmentDetails {
  topics?: string[];
  studyMaterial?: string[];
  followUps?: string[];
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

// ── AI intelligence ─────────────────────────────────────────────────────────

export type ReconcileOutcome = "new" | "duplicate" | "deadline_change" | "conflict" | "possible_duplicate";

/** How an extracted item relates to what's already in the database. */
export interface MatchSummary {
  outcome: ReconcileOutcome;
  assignmentId?: string;
  assignmentTitle?: string;
  /** The existing record's due date, for comparison. */
  currentDueAt?: string | null;
  score?: number;
  note?: string;
}

export const EXTRACTED_TYPES = ["assignment", "exam", "quiz", "project", "reading", "announcement", "other"] as const;
export type ExtractedType = (typeof EXTRACTED_TYPES)[number];

/** One academic item Claude found in a capture, email or feed, after validation and date resolution. */
export interface ExtractedItem {
  key: string;
  type: ExtractedType;
  /** "new" item, an explicit "deadline_change", a "cancellation", or plain "info". */
  action: "new" | "deadline_change" | "cancellation" | "info";
  title: string;
  description: string | null;
  classId: string | null;
  /** Local calendar date (YYYY-MM-DD) in the user's timezone, only when the source states or clearly implies it. */
  dueDate: string | null;
  dueTime: string | null;
  /** UTC instant derived from dueDate/dueTime in the user's timezone. */
  dueAt: string | null;
  dueCertainty: DueCertainty;
  /** Verbatim words from the source that the date came from. */
  dateEvidence: string | null;
  topics: string[];
  studyMaterial: string[];
  followUps: string[];
  requiresCalendarEntry: boolean;
  confidence: ConfidenceLevel;
  /** Claude's plain-language explanation of how it read this item. */
  interpretation: string;
  uncertainty: string | null;
  match: MatchSummary;
}

export interface CaptureResult {
  summary: string;
  classId: string | null;
  classConfidence: ConfidenceLevel;
  /** Set when the class could not be determined and the user must choose. */
  classQuestion: string | null;
  topicsCovered: string[];
  announcements: string[];
  questions: string[];
  items: (ExtractedItem & { status: "pending" | "applied" | "rejected"; appliedEntityId?: string | null })[];
}

export interface CaptureDTO {
  id: string;
  classId: string | null;
  text: string;
  status: "processing" | "ready" | "needs_class" | "applied" | "partial" | "rejected" | "failed";
  result: CaptureResult | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReviewItemDTO {
  id: string;
  kind: "proposal" | "conflict" | "clarification" | "possible_duplicate" | "approval";
  title: string;
  reason: string | null;
  sourceKind: SourceKind | null;
  confidence: ConfidenceLevel | null;
  proposal: Record<string, unknown>;
  evidence: { source: string; text: string; at?: string | null; link?: string | null }[];
  status: "pending" | "approved" | "rejected";
  createdAt: string;
}

export interface NotificationDTO {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  count: number;
  readAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EmailDTO {
  id: string;
  sourceKind: SourceKind;
  from: string;
  to: string | null;
  subject: string;
  snippet: string | null;
  body?: string | null;
  receivedAt: string;
  classId: string | null;
  relevant: boolean | null;
  summary: string | null;
}

export interface ChatAction {
  tool: string;
  summary: string;
  entity?: string;
  entityId?: string;
  /** True when the action was turned into an approval request instead of being executed. */
  pending?: boolean;
  ok: boolean;
}

export interface ChatMessageDTO {
  id: number;
  role: "user" | "assistant";
  text: string;
  actions: ChatAction[];
  createdAt: string;
}

export interface ConversationDTO {
  id: string;
  title: string;
  updatedAt: string;
}

export interface PriorityItemDTO {
  assignmentId: string;
  title: string;
  classId: string | null;
  kind: AssignmentKind;
  dueAt: string | null;
  score: number;
  reasons: string[];
  bucket: "urgent" | "soon" | "prepare" | "later";
}

export interface StudySessionProposal {
  title: string;
  classId: string | null;
  assignmentId: string | null;
  startsAt: string;
  endsAt: string;
  reason: string;
}

export interface BriefingContent {
  generatedAt: string;
  timezone: string;
  range: { from: string; to: string };
  schedule: { id: string; title: string; startsAt: string; endsAt: string; allDay: boolean; classId: string | null }[];
  dueToday: { id: string; title: string; dueAt: string | null; classId: string | null; kind: AssignmentKind }[];
  dueSoon: { id: string; title: string; dueAt: string | null; classId: string | null; kind: AssignmentKind }[];
  exams: { id: string; title: string; dueAt: string | null; classId: string | null; kind: AssignmentKind }[];
  incomplete: number;
  tentative: { id: string; title: string; dueAt: string | null }[];
  emails: { id: string; subject: string; from: string; receivedAt: string; summary: string | null }[];
  classUpdates: { id: string; classId: string | null; summary: string; at: string }[];
  announcements: { text: string; classId: string | null; at: string }[];
  conflicts: { a: string; b: string; at: string }[];
  overloadedDays: { date: string; count: number }[];
  priorities: PriorityItemDTO[];
  studyPlan: StudySessionProposal[];
}

export interface BriefingDTO {
  id: string;
  kind: "daily" | "weekly";
  periodKey: string;
  content: BriefingContent;
  narrative: string | null;
  createdAt: string;
  updatedAt: string;
}

export const AUTOMATION_MODES = ["auto", "review", "off"] as const;
export type AutomationMode = (typeof AUTOMATION_MODES)[number];

export interface SourceAutomation {
  /** "auto": apply clear, trusted updates; "review": everything goes to the inbox; "off": ignore. */
  mode: AutomationMode;
  autoCreate: boolean;
  autoUpdateDeadlines: boolean;
  /** Lowest confidence that may be applied automatically. */
  minConfidence: "high" | "medium";
  /** Only act on items that are clearly academic (conservative mode for personal inboxes). */
  academicOnly: boolean;
}

export interface AutomationConfig {
  sources: Record<SourceKind, SourceAutomation>;
  briefings: {
    daily: { enabled: boolean; at: string };
    weekly: { enabled: boolean; weekday: number; at: string };
  };
  /** Add proposed study sessions to the calendar without asking. Off by default. */
  autoScheduleStudy: boolean;
  /** Remind about deadlines this many hours ahead (0 = off). */
  dueReminderHours: number;
}

export interface ConnectionDTO {
  id: string;
  kind: SourceKind;
  label: string;
  status: "disconnected" | "connecting" | "connected" | "error" | "reauth_required";
  account: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
}

export interface AiStatusDTO {
  /** True when the server has an Anthropic API key. */
  claude: boolean;
  model: string;
  /** True when Google OAuth credentials are configured, so Gmail can be connected. */
  google: boolean;
  pendingReview: number;
  unreadNotifications: number;
  jobs: { queued: number; failed: number; dead: number };
}
