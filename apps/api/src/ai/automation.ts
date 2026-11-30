import { eq } from "drizzle-orm";
import { decide, type Decision, type Proposal } from "@pc/ai-engine";
import { userPreferences, type Database } from "@pc/database";
import { SOURCE_KINDS, type AutomationConfig, type ExtractedItem, type ReconcileOutcome, type SourceAutomation, type SourceKind } from "@pc/shared-types";
import { z } from "zod";

const src = (mode: SourceAutomation["mode"], o: Partial<SourceAutomation> = {}): SourceAutomation => ({
  mode,
  autoCreate: mode === "auto",
  autoUpdateDeadlines: mode === "auto",
  minConfidence: "high",
  academicOnly: false,
  ...o,
});

/** Starting points from the product brief; every value is editable in Settings. */
export const DEFAULT_AUTOMATION: AutomationConfig = {
  sources: {
    // Canvas: import clear assignment deadlines automatically.
    canvas_ics: src("auto"),
    canvas_api: src("auto"),
    // School Gmail: clear teacher announcements automatically; uncertain items to review.
    gmail_school: src("auto"),
    // Palomar: clear course deadlines automatically; ambiguous items stay in the review inbox.
    palomar_email: src("auto"),
    // Main Gmail: conservative; nothing is created without approval, and only clearly academic mail is analyzed.
    gmail_main: src("review", { academicOnly: true }),
    // Class Capture always shows a preview first; these settings apply to its review step.
    class_capture: src("review"),
    manual: src("review"),
    google_calendar: src("review"),
  },
  briefings: { daily: { enabled: true, at: "07:00" }, weekly: { enabled: true, weekday: 0, at: "18:00" } },
  autoScheduleStudy: false,
  dueReminderHours: 24,
};

const sourceSchema = z.object({
  mode: z.enum(["auto", "review", "off"]),
  autoCreate: z.boolean(),
  autoUpdateDeadlines: z.boolean(),
  minConfidence: z.enum(["high", "medium"]),
  academicOnly: z.boolean(),
});
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const automationPatch = z
  .object({
    sources: z.partialRecord(z.enum(SOURCE_KINDS), sourceSchema.partial()),
    briefings: z.object({
      daily: z.object({ enabled: z.boolean(), at: hhmm }).partial(),
      weekly: z.object({ enabled: z.boolean(), weekday: z.number().int().min(0).max(6), at: hhmm }).partial(),
    }).partial(),
    autoScheduleStudy: z.boolean(),
    dueReminderHours: z.number().int().min(0).max(168),
  })
  .partial()
  .strict();

function merge(stored: unknown): AutomationConfig {
  const s = (stored ?? {}) as Partial<AutomationConfig>;
  const sources = { ...DEFAULT_AUTOMATION.sources };
  for (const k of SOURCE_KINDS) sources[k] = { ...DEFAULT_AUTOMATION.sources[k], ...(s.sources?.[k] ?? {}) };
  return {
    sources,
    briefings: {
      daily: { ...DEFAULT_AUTOMATION.briefings.daily, ...(s.briefings?.daily ?? {}) },
      weekly: { ...DEFAULT_AUTOMATION.briefings.weekly, ...(s.briefings?.weekly ?? {}) },
    },
    autoScheduleStudy: s.autoScheduleStudy ?? DEFAULT_AUTOMATION.autoScheduleStudy,
    dueReminderHours: s.dueReminderHours ?? DEFAULT_AUTOMATION.dueReminderHours,
  };
}

export async function loadUserSettings(db: Database, userId: string) {
  const [p] = await db.select().from(userPreferences).where(eq(userPreferences.userId, userId));
  return { tz: p?.timezone ?? "America/Los_Angeles", automation: merge(p?.automation) };
}

export async function saveAutomation(db: Database, userId: string, patch: z.infer<typeof automationPatch>) {
  const { automation } = await loadUserSettings(db, userId);
  const next = merge({
    ...automation,
    ...patch,
    sources: Object.fromEntries(SOURCE_KINDS.map((k) => [k, { ...automation.sources[k], ...(patch.sources?.[k] ?? {}) }])),
    briefings: {
      daily: { ...automation.briefings.daily, ...(patch.briefings?.daily ?? {}) },
      weekly: { ...automation.briefings.weekly, ...(patch.briefings?.weekly ?? {}) },
    },
  });
  await db
    .insert(userPreferences)
    .values({ userId, automation: next })
    .onConflictDoUpdate({ target: userPreferences.userId, set: { automation: next, updatedAt: new Date() } });
  return next;
}

const ENTITY_CATEGORY: Record<string, string> = { exam: "exam", quiz: "quiz", project: "project", reading: "reading", assignment: "assignment", other: "other", announcement: "announcement" };

/**
 * Turns an extracted item + reconciliation outcome into a decision using the user's per-source rules
 * and the hard safety rails in @pc/ai-engine (destructive changes, conflicts and edits to user-entered
 * records always need approval; confidence alone never authorizes them).
 */
export function decideFor(
  item: Pick<ExtractedItem, "type" | "confidence" | "dueCertainty" | "classId" | "action">,
  outcome: ReconcileOutcome,
  sourceKind: SourceKind,
  config: AutomationConfig,
  existingSource?: string | null,
): Decision {
  const rules = config.sources[sourceKind];
  if (rules.mode === "off") return { kind: "ignore", reason: "Automation is off for this source" };
  // Checked before duplicates: a cancellation usually refers to something that already exists.
  if (item.action === "cancellation") return { kind: "review", reason: "Cancellations remove plans and always need your approval" };
  if (outcome === "duplicate") return { kind: "apply", reason: "Already known; link the source only" };
  if (outcome === "possible_duplicate") return { kind: "review", reason: "Might be the same as an existing item" };
  if (item.dueCertainty === "tentative") return { kind: "review", reason: "The date isn't firm" };
  if (rules.academicOnly && !item.classId) return { kind: "review", reason: "Not clearly tied to one of your classes" };
  if (!item.classId) return { kind: "review", reason: "Couldn't tell which class this is for" };

  const proposal: Proposal = {
    action: outcome === "deadline_change" ? "reschedule" : "create",
    entity: "assignment",
    category: ENTITY_CATEGORY[item.type] ?? "other",
    source: sourceKind,
    confidence: item.confidence,
    overwritesUserEdit: outcome === "deadline_change" && (existingSource === "manual" || existingSource === "class_capture"),
    conflictsWithOtherSource: outcome === "conflict",
  };
  return decide(proposal, {
    trustedSources: rules.mode === "auto" ? [sourceKind] : [],
    autoCreateCategories: rules.autoCreate ? Object.values(ENTITY_CATEGORY) : [],
    allowAutoReschedule: rules.autoUpdateDeadlines,
    allowAutoComplete: false,
    overrides: rules.minConfidence === "medium" ? { medium: "apply" } : undefined,
  });
}
