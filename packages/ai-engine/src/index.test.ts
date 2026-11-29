import { describe, expect, it } from "vitest";
import { decide, type AutomationSettings, type Proposal } from "./index.ts";

const settings: AutomationSettings = {
  trustedSources: ["canvas_ics"],
  autoCreateCategories: ["assignment"],
  allowAutoReschedule: false,
  allowAutoComplete: false,
};
const p = (over: Partial<Proposal> = {}): Proposal => ({
  action: "create",
  entity: "assignment",
  category: "assignment",
  source: "canvas_ics",
  confidence: "high",
  overwritesUserEdit: false,
  conflictsWithOtherSource: false,
  ...over,
});

describe("decide", () => {
  it("auto-applies high-confidence creates from trusted sources", () => {
    expect(decide(p(), settings).kind).toBe("apply");
  });
  it("uses review for medium and clarify for low by default", () => {
    expect(decide(p({ confidence: "medium" }), settings).kind).toBe("review");
    expect(decide(p({ confidence: "low" }), settings).kind).toBe("clarify");
  });
  it("requires review for untrusted sources and disabled categories/actions", () => {
    expect(decide(p({ source: "gmail_main" }), settings).kind).toBe("review");
    expect(decide(p({ category: "exam" }), settings).kind).toBe("review");
    expect(decide(p({ action: "reschedule" }), settings).kind).toBe("review");
    expect(decide(p({ action: "complete" }), { ...settings, allowAutoComplete: true }).kind).toBe("apply");
  });
  it("never lets confidence or overrides authorize destructive or conflicting changes", () => {
    const permissive = { ...settings, overrides: { high: "apply", medium: "apply", low: "apply" } } as const;
    expect(decide(p({ action: "delete" }), permissive).kind).toBe("review");
    expect(decide(p({ conflictsWithOtherSource: true }), permissive).kind).toBe("review");
    expect(decide(p({ overwritesUserEdit: true }), permissive).kind).toBe("review");
  });
  it("honours user overrides of defaults", () => {
    expect(decide(p({ confidence: "low" }), { ...settings, overrides: { low: "ignore" } }).kind).toBe("ignore");
  });
});
