import type { LlmClient, LlmRequest, LlmResponse } from "../src/ai/llm.ts";
import type { WireExtraction } from "../src/ai/extract.ts";

/**
 * A stand-in for Claude that returns scripted responses and records every request, so tests can
 * check both what we send (prompts, tools, schema) and what the app does with the answers.
 * It never claims anything about model quality: it exercises our pipeline, validation and DB writes.
 */
export class ScriptedLlm implements LlmClient {
  readonly model = "scripted-claude";
  requests: LlmRequest[] = [];
  private queue: ((req: LlmRequest) => LlmResponse | Promise<LlmResponse>)[] = [];
  fallback: ((req: LlmRequest) => LlmResponse | Promise<LlmResponse>) | null = null;

  reset() {
    this.queue = [];
    this.fallback = null;
  }

  push(...rs: ((req: LlmRequest) => LlmResponse | Promise<LlmResponse>)[]) {
    this.queue.push(...rs);
    return this;
  }

  async create(req: LlmRequest): Promise<LlmResponse> {
    this.requests.push(structuredClone(req));
    const next = this.queue.shift() ?? this.fallback;
    if (!next) throw new Error("ScriptedLlm: no response queued");
    return next(req);
  }

  /** The text of the last user turn sent. */
  lastPrompt() {
    const last = this.requests.at(-1)!.messages.at(-1)!;
    return typeof last.content === "string" ? last.content : (last.content ?? []).map((b) => ("text" in b ? b.text : "")).join("\n");
  }
}

let n = 0;
export function message(content: unknown[], stop: LlmResponse["stop_reason"] = "end_turn"): LlmResponse {
  return {
    id: `msg_${++n}`,
    type: "message",
    role: "assistant",
    model: "scripted-claude",
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 10 },
  } as unknown as LlmResponse;
}

export const json = (obj: unknown) => () => message([{ type: "text", text: JSON.stringify(obj) }]);
export const text = (t: string) => () => message([{ type: "text", text: t }]);
export const toolCalls = (...calls: { name: string; input: unknown }[]) => () =>
  message(
    calls.map((c, i) => ({ type: "tool_use", id: `toolu_${++n}_${i}`, name: c.name, input: c.input })),
    "tool_use",
  );
export const fail = (err: Error) => () => {
  throw err;
};

type Item = WireExtraction["items"][number];
export function item(partial: Partial<Item> & Pick<Item, "title">): Item {
  return {
    type: "assignment",
    action: "new",
    description: null,
    classId: null,
    date: null,
    time: null,
    dateKind: "due",
    dateEvidence: null,
    dateCertainty: "none",
    previousDate: null,
    topics: [],
    studyMaterial: [],
    followUps: [],
    requiresCalendarEntry: false,
    confidence: "high",
    interpretation: "Read directly from the text.",
    uncertainty: null,
    ...partial,
  };
}

export function extraction(partial: Partial<WireExtraction>): WireExtraction {
  return {
    relevant: true,
    relevanceReason: "About a class",
    summary: "Class update",
    classId: null,
    classConfidence: "high",
    classReason: "Named in the text",
    topicsCovered: [],
    announcements: [],
    questions: [],
    items: [],
    ...partial,
  };
}

/** Monday 30 Nov 2026, 10:00 in Los Angeles (18:00 UTC). */
export const NOW = new Date("2026-11-30T18:00:00Z");
