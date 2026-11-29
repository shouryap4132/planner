/**
 * Automation policy: decides what happens to a proposed change extracted by Claude.
 * Claude extraction itself (Phase 3) produces `Proposal`s; this module is the gate in front of
 * any write. Confidence alone can never authorize a destructive action.
 */
import type { ConfidenceLevel, SourceKind } from "@pc/shared-types";

export type ProposedAction = "create" | "update" | "complete" | "reschedule" | "delete";

export interface Proposal {
  action: ProposedAction;
  entity: "assignment" | "event" | "class" | "note";
  category: string;
  source: SourceKind;
  confidence: ConfidenceLevel;
  /** True when the change would alter a value the user (not a source) set. */
  overwritesUserEdit: boolean;
  /** True when another source disagrees with this one. */
  conflictsWithOtherSource: boolean;
}

export interface AutomationSettings {
  trustedSources: SourceKind[];
  /** Categories allowed to be auto-created; empty = none. */
  autoCreateCategories: string[];
  allowAutoReschedule: boolean;
  allowAutoComplete: boolean;
  /** User overrides of the default per-confidence behaviour. */
  overrides?: Partial<Record<ConfidenceLevel, Decision["kind"]>>;
}

export type Decision =
  | { kind: "apply"; reason: string }
  | { kind: "review"; reason: string }
  | { kind: "clarify"; reason: string }
  | { kind: "ignore"; reason: string };

const DEFAULTS: Record<ConfidenceLevel, Decision["kind"]> = { high: "apply", medium: "review", low: "clarify" };
const DESTRUCTIVE: ProposedAction[] = ["delete"];

export function decide(p: Proposal, s: AutomationSettings): Decision {
  // Hard safety rails: evaluated before confidence and not overridable by settings.
  if (DESTRUCTIVE.includes(p.action)) return { kind: "review", reason: "Destructive actions always need your approval" };
  if (p.conflictsWithOtherSource) return { kind: "review", reason: "Sources disagree" };
  if (p.overwritesUserEdit) return { kind: "review", reason: "Would overwrite something you edited" };

  const base = s.overrides?.[p.confidence] ?? DEFAULTS[p.confidence];
  if (base !== "apply") return { kind: base, reason: `${p.confidence} confidence` };

  // "apply" additionally requires the user's per-source and per-action permissions.
  if (!s.trustedSources.includes(p.source)) return { kind: "review", reason: "Source is not trusted for automation" };
  if (p.action === "create" && !s.autoCreateCategories.includes(p.category)) {
    return { kind: "review", reason: `Auto-create is off for "${p.category}"` };
  }
  if (p.action === "reschedule" && !s.allowAutoReschedule) return { kind: "review", reason: "Auto-reschedule is off" };
  if (p.action === "complete" && !s.allowAutoComplete) return { kind: "review", reason: "Auto-complete is off" };
  return { kind: "apply", reason: "Trusted source, high confidence, no conflicts" };
}
