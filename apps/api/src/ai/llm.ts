import Anthropic from "@anthropic-ai/sdk";

export type LlmRequest = Omit<Anthropic.Beta.MessageCreateParamsNonStreaming, "model" | "betas" | "fallbacks"> & {
  model?: string;
};
export type LlmResponse = Anthropic.Beta.BetaMessage;

/** The one seam between the app and Claude. Tests substitute a scripted client. */
export interface LlmClient {
  readonly model: string;
  create(req: LlmRequest): Promise<LlmResponse>;
}

export class LlmUnavailableError extends Error {
  constructor() {
    super("Claude isn't configured. Add ANTHROPIC_API_KEY to the server's environment.");
  }
}

/** Errors worth retrying later (rate limits, overload, network); anything else is permanent. */
export function isRetryable(e: unknown): boolean {
  if (e instanceof Anthropic.RateLimitError) return true;
  if (e instanceof Anthropic.InternalServerError) return true;
  if (e instanceof Anthropic.APIConnectionError) return true;
  if (e instanceof Anthropic.APIError) return (e.status ?? 0) >= 500 || e.status === 408 || e.status === 409;
  return (e as { retryable?: boolean })?.retryable === true;
}

export function anthropicClient(apiKey: string, model: string): LlmClient {
  const client = new Anthropic({ apiKey, maxRetries: 2, timeout: 120_000 });
  return {
    model,
    create: (req) =>
      client.beta.messages.create({
        ...req,
        model: req.model ?? model,
        // Opt-in server-side fallback: if the model declines for policy reasons, the API retries on
        // its default fallback model instead of failing the request.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      }),
  };
}

export function textOf(msg: LlmResponse): string {
  return msg.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
}

/** Throws with a useful message for responses that can't be used. */
export function assertUsable(msg: LlmResponse) {
  if (msg.stop_reason === "refusal") throw Object.assign(new Error("Claude declined to process this content"), { retryable: false });
  if (msg.stop_reason === "max_tokens") throw Object.assign(new Error("Claude's response was cut off (max_tokens)"), { retryable: true });
}
