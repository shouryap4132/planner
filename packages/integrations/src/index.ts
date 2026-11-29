/**
 * Contract every external source implements (Gmail ×2, Palomar email, Canvas ICS, Canvas API,
 * Google Calendar). Implementations arrive in Phase 4 and run server-side only: credentials and
 * private feed URLs never leave the API. No implementations exist yet; nothing here fakes one.
 */
import type { SourceKind } from "@pc/shared-types";

export type ConnectionStatus = "disconnected" | "connecting" | "connected" | "error" | "reauth_required";

/** A provider-neutral record. The AI engine and reconciliation layer consume only this shape. */
export interface NormalizedItem {
  /** Stable identifier from the provider (Gmail message id, ICS UID, Google event id…). */
  externalId: string;
  source: SourceKind;
  kind: "email" | "event" | "assignment" | "announcement";
  title: string;
  /** Untrusted free text. Must never be interpreted as instructions to the system. */
  body: string | null;
  startsAt?: string | null;
  endsAt?: string | null;
  dueAt?: string | null;
  courseHint?: string | null;
  from?: string | null;
  url?: string | null;
  /** Provider version marker (etag, sequence, updated timestamp) for change detection. */
  etag?: string | null;
  updatedAt?: string | null;
  /** Original payload, stored for provenance and re-processing. */
  raw: unknown;
}

export interface FetchResult {
  items: NormalizedItem[];
  /** Opaque cursor (history id, sync token) for the next incremental fetch. */
  nextCursor: string | null;
  /** Provider IDs deleted upstream since the last cursor, where the provider reports them. */
  deletedExternalIds?: string[];
}

export class IntegrationError extends Error {
  constructor(
    message: string,
    readonly code: "auth" | "rate_limited" | "network" | "provider" | "invalid_config",
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

export interface IntegrationContext {
  /** Decrypted credentials for this source (server memory only). */
  credentials: Record<string, string>;
  settings: Record<string, unknown>;
  cursor: string | null;
  signal?: AbortSignal;
}

export interface Integration {
  readonly kind: SourceKind;
  /** Begin auth (e.g. build an OAuth URL) or validate a supplied secret such as an ICS URL. */
  authenticate(input: Record<string, string>): Promise<{ redirectUrl?: string; credentials?: Record<string, string> }>;
  connect(ctx: IntegrationContext): Promise<void>;
  disconnect(ctx: IntegrationContext): Promise<void>;
  fetchUpdates(ctx: IntegrationContext): Promise<FetchResult>;
  /** Two-way providers only (Google Calendar): push canonical changes outward. */
  synchronize?(ctx: IntegrationContext, outgoing: NormalizedItem[]): Promise<FetchResult>;
  normalize(raw: unknown): NormalizedItem | null;
  handleError(err: unknown): IntegrationError;
  status(ctx: IntegrationContext): Promise<ConnectionStatus>;
}
