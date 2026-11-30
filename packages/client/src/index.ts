/**
 * Transport-agnostic API client shared by the web and desktop apps.
 * Web uses fetch + an httpOnly cookie; desktop routes requests through the Electron main
 * process, which holds the session token. Neither renderer ever sees a raw token.
 */
import type {
  AiStatusDTO,
  AssignmentDTO,
  AutomationConfig,
  BriefingDTO,
  CaptureDTO,
  ChatAction,
  ChatMessageDTO,
  ConnectionDTO,
  ConversationDTO,
  EmailDTO,
  NotificationDTO,
  PriorityItemDTO,
  ReviewItemDTO,
  StudySessionProposal,
  CalendarEventDTO,
  ChangeDTO,
  ChangesResponse,
  ClassDTO,
  NoteDTO,
  PreferencesDTO,
  UserDTO,
} from "@pc/shared-types";
import type {
  AssignmentCreate,
  AssignmentPatch,
  ClassCreate,
  ClassPatch,
  EventCreate,
  EventPatch,
  NoteCreate,
  NotePatch,
  PreferencesPatch,
} from "@pc/validation";

export { createFetchTransport } from "./fetch-transport.ts";

export interface TransportResponse {
  status: number;
  body: unknown;
}

export interface Transport {
  request(method: string, path: string, body?: unknown): Promise<TransportResponse>;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: unknown,
  ) {
    super(message);
  }
  get isConflict() {
    return this.status === 409 && this.code === "version_conflict";
  }
  get isUnauthorized() {
    return this.status === 401;
  }
}

/** Thrown when the network (not the server) failed; callers may queue and retry. */
export class NetworkError extends Error {}

export function createApi(transport: Transport) {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: TransportResponse;
    try {
      res = await transport.request(method, path, body);
    } catch (e) {
      throw new NetworkError(e instanceof Error ? e.message : "Network unavailable");
    }
    if (res.status === 0) throw new NetworkError("Network unavailable");
    if (res.status >= 400) {
      const b = (res.body ?? {}) as { error?: string; message?: string };
      throw new ApiError(res.status, b.error ?? "error", b.message ?? `Request failed (${res.status})`, res.body);
    }
    return res.body as T;
  }

  const resource = <DTO extends { id: string; version: number }, C, P>(base: string) => ({
    list: (query = "") => call<DTO[]>("GET", `${base}${query}`),
    get: (id: string) => call<DTO>("GET", `${base}/${id}`),
    create: (input: C) => call<DTO>("POST", base, input),
    update: (id: string, patch: Omit<P, "baseVersion">, baseVersion: number) =>
      call<DTO>("PATCH", `${base}/${id}`, { ...patch, baseVersion }),
    remove: (id: string, baseVersion: number) => call<void>("DELETE", `${base}/${id}?baseVersion=${baseVersion}`),
  });

  return {
    auth: {
      login: (email: string, password: string, client: "web" | "desktop") =>
        call<{ user: UserDTO; token?: string; expiresAt?: string }>("POST", "/v1/auth/login", { email, password, client }),
      register: (input: { email: string; password: string; displayName: string }, client: "web" | "desktop") =>
        call<{ user: UserDTO; token?: string; expiresAt?: string }>("POST", "/v1/auth/register", { ...input, client }),
      logout: () => call<void>("POST", "/v1/auth/logout"),
    },
    me: () => call<{ user: UserDTO }>("GET", "/v1/me"),
    preferences: {
      get: () => call<PreferencesDTO>("GET", "/v1/preferences"),
      update: (patch: PreferencesPatch) => call<PreferencesDTO>("PATCH", "/v1/preferences", patch),
    },
    classes: resource<ClassDTO, ClassCreate, ClassPatch>("/v1/classes"),
    assignments: resource<AssignmentDTO, AssignmentCreate, AssignmentPatch>("/v1/assignments"),
    events: {
      ...resource<CalendarEventDTO, EventCreate, EventPatch>("/v1/events"),
      range: (from: Date, to: Date) =>
        call<CalendarEventDTO[]>(
          "GET",
          `/v1/events?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`,
        ),
    },
    notes: resource<NoteDTO, NoteCreate, NotePatch>("/v1/notes"),
    sync: {
      changes: (since: number) => call<ChangesResponse>("GET", `/v1/sync/changes?since=${since}`),
    },
    ai: {
      status: () => call<AiStatusDTO>("GET", "/v1/ai/status"),
      captures: {
        list: (classId?: string) => call<CaptureDTO[]>("GET", `/v1/ai/captures${classId ? `?classId=${classId}` : ""}`),
        get: (id: string) => call<CaptureDTO>("GET", `/v1/ai/captures/${id}`),
        create: (text: string, classId?: string | null) => call<CaptureDTO>("POST", "/v1/ai/captures", { text, classId: classId ?? null }),
        setClass: (id: string, classId: string) => call<CaptureDTO>("POST", `/v1/ai/captures/${id}/class`, { classId }),
        apply: (id: string, items: CaptureItemDecision[]) => call<{ capture: CaptureDTO; applied: string[] }>("POST", `/v1/ai/captures/${id}/apply`, { items }),
      },
      review: {
        list: (status: "pending" | "approved" | "rejected" = "pending") => call<ReviewItemDTO[]>("GET", `/v1/ai/review?status=${status}`),
        decide: (id: string, body: { decision: "approve" | "reject"; resolution?: Resolution; edits?: CaptureItemDecision["edits"] }) =>
          call<{ status: string; summary: string }>("POST", `/v1/ai/review/${id}`, body),
      },
      notifications: {
        list: () => call<NotificationDTO[]>("GET", "/v1/ai/notifications"),
        read: (ids?: string[]) => call<{ ok: true }>("POST", "/v1/ai/notifications/read", ids ? { ids } : {}),
      },
      emails: {
        list: (q: { classId?: string; relevant?: boolean } = {}) =>
          call<EmailDTO[]>("GET", `/v1/ai/emails?${new URLSearchParams({ ...(q.classId ? { classId: q.classId } : {}), ...(q.relevant !== undefined ? { relevant: String(q.relevant) } : {}) })}`),
        get: (id: string) => call<EmailDTO>("GET", `/v1/ai/emails/${id}`),
      },
      chat: {
        conversations: () => call<ConversationDTO[]>("GET", "/v1/ai/conversations"),
        messages: (id: string) => call<ChatMessageDTO[]>("GET", `/v1/ai/conversations/${id}/messages`),
        remove: (id: string) => call<void>("DELETE", `/v1/ai/conversations/${id}`),
        send: (body: { conversationId?: string | null; message: string; classId?: string | null }) =>
          call<{ conversationId: string; reply: ChatMessageDTO; actions: ChatAction[] }>("POST", "/v1/ai/chat", body),
      },
      briefings: {
        latest: (kind: "daily" | "weekly") => call<BriefingDTO | null>("GET", `/v1/ai/briefings/latest?kind=${kind}`),
        generate: (kind: "daily" | "weekly") => call<BriefingDTO>("POST", "/v1/ai/briefings", { kind }),
      },
      priorities: () => call<{ items: PriorityItemDTO[]; overloadedDays: { date: string; count: number }[]; studyPlan: StudySessionProposal[] }>("GET", "/v1/ai/priorities"),
      automation: {
        get: () => call<AutomationConfig>("GET", "/v1/ai/automation"),
        update: (patch: DeepPartial<AutomationConfig>) => call<AutomationConfig>("PATCH", "/v1/ai/automation", patch),
      },
      jobs: {
        list: () => call<AiJobDTO[]>("GET", "/v1/ai/jobs"),
        retry: (id: string) => call<{ ok: true }>("POST", `/v1/ai/jobs/${id}/retry`),
      },
    },
    integrations: {
      list: () => call<ConnectionDTO[]>("GET", "/v1/integrations"),
      addCanvasIcs: (url: string, label?: string) => call<ConnectionDTO>("POST", "/v1/integrations/canvas-ics", { url, label }),
      startGoogle: (kind: "gmail_main" | "gmail_school" | "palomar_email") => call<{ url: string }>("POST", "/v1/integrations/google/start", { kind }),
      sync: (id: string) => call<{ ok: true }>("POST", `/v1/integrations/${id}/sync`),
      remove: (id: string) => call<void>("DELETE", `/v1/integrations/${id}`),
    },
  };
}

export type Api = ReturnType<typeof createApi>;

export type Resolution = "use_new" | "keep_current" | "same" | "separate";
export interface CaptureItemDecision {
  key: string;
  approve: boolean;
  resolution?: Resolution;
  edits?: Partial<{ title: string; type: string; classId: string | null; dueDate: string | null; dueTime: string | null; dueCertainty: string; description: string | null }>;
}
export interface AiJobDTO {
  id: string;
  kind: string;
  status: "queued" | "running" | "succeeded" | "failed" | "dead";
  attempts: number;
  lastError: string | null;
  updatedAt: string;
  runAt: string;
  steps: string[] | null;
}
type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

// ── Realtime ────────────────────────────────────────────────────────────────

export type StreamEvent = { type: "hello"; latestSeq: number } | { type: "change"; change: ChangeDTO };
export type ConnectionState = "connecting" | "live" | "reconnecting" | "offline";

/** Platform hook that opens the server's SSE stream and reports events until `close()`. */
export interface StreamSource {
  open(handlers: { onEvent: (e: StreamEvent) => void; onError: () => void }): { close(): void };
}

/**
 * Keeps a client current: listens to pushed changes, and after every (re)connect pulls the
 * change feed from the last seen sequence so nothing is missed while disconnected.
 */
export class SyncEngine {
  private lastSeq = 0;
  private conn: { close(): void } | null = null;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  state: ConnectionState = "offline";

  constructor(
    private readonly api: Api,
    private readonly source: StreamSource,
    private readonly clientId: string,
    private readonly onChanges: (changes: ChangeDTO[], opts: { full: boolean }) => void,
    private readonly onState: (s: ConnectionState) => void,
  ) {}

  start(initialSeq = 0) {
    this.stopped = false;
    this.lastSeq = initialSeq;
    this.connect();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.conn?.close();
    this.conn = null;
    this.setState("offline");
  }

  /** Reconnect immediately (e.g. when the OS reports the network is back). */
  nudge() {
    if (this.stopped || this.state === "live") return;
    if (this.timer) clearTimeout(this.timer);
    this.retry = 0;
    this.connect();
  }

  private setState(s: ConnectionState) {
    this.state = s;
    this.onState(s);
  }

  private connect() {
    this.conn?.close();
    this.setState(this.retry === 0 ? "connecting" : "reconnecting");
    this.conn = this.source.open({
      onEvent: (e) => void this.handle(e),
      onError: () => this.scheduleReconnect(),
    });
  }

  private scheduleReconnect() {
    this.conn?.close();
    this.conn = null;
    if (this.stopped) return;
    this.retry++;
    this.setState(this.retry > 3 ? "offline" : "reconnecting");
    // Exponential backoff with jitter, capped at 30 s.
    const delay = Math.min(30_000, 500 * 2 ** Math.min(this.retry, 6)) * (0.75 + Math.random() * 0.5);
    this.timer = setTimeout(() => this.connect(), delay);
  }

  private async handle(e: StreamEvent) {
    if (e.type === "hello") {
      this.retry = 0;
      this.setState("live");
      if (e.latestSeq > this.lastSeq) await this.catchUp();
      return;
    }
    if (e.change.seq <= this.lastSeq) return;
    this.lastSeq = e.change.seq;
    this.onChanges([e.change], { full: false });
  }

  private async catchUp() {
    const first = this.lastSeq === 0;
    try {
      for (;;) {
        const res = await this.api.sync.changes(this.lastSeq);
        if (res.changes.length) this.onChanges(res.changes, { full: first });
        this.lastSeq = Math.max(this.lastSeq, res.latestSeq);
        if (res.changes.length < 500) break;
      }
    } catch {
      this.scheduleReconnect();
    }
  }

  get seq() {
    return this.lastSeq;
  }

  /** True when a change came from this very client (used to skip redundant refetches). */
  isOwn(change: ChangeDTO) {
    return change.originClientId === this.clientId;
  }
}

/** Parses a Server-Sent Events byte stream into StreamEvents. Used by fetch-based sources. */
export function createSseParser(onEvent: (e: StreamEvent) => void) {
  let buffer = "";
  return (chunk: string) => {
    buffer += chunk.replace(/\r\n/g, "\n");
    let idx: number;
    while ((idx = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      let event = "message";
      const data: string[] = [];
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
      }
      if (!data.length) continue;
      try {
        const parsed = JSON.parse(data.join("\n"));
        if (event === "hello") onEvent({ type: "hello", latestSeq: parsed.latestSeq });
        else if (event === "change") onEvent({ type: "change", change: parsed });
      } catch {
        /* ignore malformed frames */
      }
    }
  };
}
