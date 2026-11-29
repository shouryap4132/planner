/**
 * Offline-first proxy for the desktop app. Runs in the Electron main process between the renderer
 * and the API, backed by SQLite (node:sqlite).
 *
 *  Reads  → network when reachable, merged into the local store, always answered FROM the store,
 *           so the UI sees one consistent view that includes not-yet-synced local changes.
 *  Writes → sent directly when online with an empty queue; otherwise applied locally and appended
 *           to a persistent outbox, then replayed in order when the server is reachable.
 *
 * Guarantees:
 *  - Nothing is silently discarded. A queued change leaves the outbox only when the server accepts
 *    it (or already has it) or when the user explicitly discards it.
 *  - Writes stay version-checked. Each replayed edit carries the server version it was based on;
 *    edits chained on top of other queued edits are rebased on the version the server returned.
 *  - Replays are idempotent: creates carry client-generated ids; a lost response is detected and
 *    treated as success instead of producing duplicates or spurious conflicts.
 */
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { OfflineIssue, OfflineState } from "@pc/shared-types";

export type Entity = "class" | "assignment" | "event" | "note";
type Rec = Record<string, unknown> & { id: string; version: number };

export interface ProxyResponse {
  status: number;
  body: unknown;
}
export type Send = (method: string, path: string, body?: unknown) => Promise<ProxyResponse>;

const COLLECTIONS: Record<string, Entity> = { classes: "class", assignments: "assignment", events: "event", notes: "note" };
const PATH_OF: Record<Entity, string> = { class: "classes", assignment: "assignments", event: "events", note: "notes" };

const DEFAULTS: Record<Entity, Record<string, unknown>> = {
  class: { code: null, instructor: null, location: null, color: "#5B8DEF", archived: false },
  assignment: {
    classId: null,
    description: null,
    kind: "assignment",
    status: "todo",
    priority: "normal",
    dueAt: null,
    completedAt: null,
    source: "manual",
  },
  event: { classId: null, description: null, location: null, category: "other", allDay: false, source: "manual" },
  note: { classId: null, body: "" },
};

type Route =
  | { kind: "collection"; entity: Entity; query: URLSearchParams }
  | { kind: "item"; entity: Entity; id: string; query: URLSearchParams }
  | { kind: "me" }
  | { kind: "preferences" }
  | { kind: "other" };

export function route(path: string): Route {
  const [p = "", q = ""] = path.split("?");
  const query = new URLSearchParams(q);
  if (p === "/v1/me") return { kind: "me" };
  if (p === "/v1/preferences") return { kind: "preferences" };
  const m = /^\/v1\/(classes|assignments|events|notes)(?:\/([0-9a-fA-F-]{36}))?$/.exec(p);
  if (!m) return { kind: "other" };
  const entity = COLLECTIONS[m[1]!]!;
  return m[2] ? { kind: "item", entity, id: m[2].toLowerCase(), query } : { kind: "collection", entity, query };
}

const ok = (s: number) => s >= 200 && s < 300;
/** Server unreachable or unhealthy: keep the change queued and retry later. */
const transient = (s: number) => s === 0 || s === 408 || s === 429 || s >= 500;

interface OpRow {
  seq: number;
  entity: string;
  entity_id: string;
  method: string;
  body: string | null;
  base_version: number | null;
  chained: number;
  status: "pending" | "conflict" | "failed";
  error: string | null;
  current: string | null;
}

export class OfflineEngine {
  private online = true;
  private flushing = false;
  private flushAgain = false;
  private probeTimer: ReturnType<typeof setTimeout> | null = null;
  private probeDelay = 2_000;
  private lastSyncedAt: string | null = null;

  constructor(
    private readonly db: DatabaseSync,
    private readonly send: Send,
    private readonly onState: (s: OfflineState) => void = () => {},
    private readonly now: () => Date = () => new Date(),
  ) {
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS records (
        entity TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL,
        server_version INTEGER, deleted INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (entity, id));
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS outbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        entity TEXT NOT NULL, entity_id TEXT NOT NULL, method TEXT NOT NULL,
        body TEXT, base_version INTEGER, chained INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending', error TEXT, current TEXT,
        created_at TEXT NOT NULL);
    `);
    this.lastSyncedAt = this.kvGet<string>("lastSyncedAt");
  }

  /** Transport failures of any kind (including a throwing send) count as "network unavailable". */
  private async call(method: string, path: string, body?: unknown): Promise<ProxyResponse> {
    if (this.disposed) return { status: 0, body: null };
    try {
      return await this.send(method, path, body);
    } catch {
      return { status: 0, body: null };
    }
  }

  // ── Public API ────────────────────────────────────────────────────────────

  async request(method: string, path: string, body?: unknown): Promise<ProxyResponse> {
    const r = route(path);
    if (r.kind === "other") return this.passThrough(method, path, body);
    if (method === "GET") return this.read(r, path);
    if (r.kind === "preferences" && method === "PATCH") return this.writePreferences(path, body);
    if (r.kind === "collection" && method === "POST") return this.write(r.entity, "POST", path, ensureId(body));
    if (r.kind === "item" && (method === "PATCH" || method === "DELETE")) return this.write(r.entity, method, path, body, r);
    return this.passThrough(method, path, body);
  }

  state(): OfflineState {
    const pending = Number(this.db.prepare(`SELECT COUNT(*) AS n FROM outbox WHERE status = 'pending'`).get()!.n);
    return { online: this.online, pending, syncing: this.flushing, issues: this.issues(), lastSyncedAt: this.lastSyncedAt };
  }

  /** Try to reach the server now (network came back, machine woke up, user clicked retry). */
  kick() {
    this.probeDelay = 2_000;
    void this.flush();
  }

  /**
   * The user's decision on a conflicted or failed change.
   * "retry": resend (a conflict is rebased on the server's current version, i.e. "keep mine").
   * "discard": drop this change and every later queued change to the same record.
   */
  async resolve(opId: number, action: "retry" | "discard") {
    const op = this.db.prepare(`SELECT * FROM outbox WHERE seq = ?`).get(opId) as unknown as OpRow | undefined;
    if (!op) return;
    if (action === "discard") {
      this.db.prepare(`DELETE FROM outbox WHERE entity = ? AND entity_id = ? AND seq >= ?`).run(op.entity, op.entity_id, op.seq);
      if (op.entity !== "preferences" && !this.hasPendingFor(op.entity, op.entity_id)) {
        // Fall back to the server's version (if known); the next read refreshes it.
        const current = op.current ? (JSON.parse(op.current) as Rec) : null;
        if (current) this.putRecord(op.entity as Entity, current, current.version);
        else this.db.prepare(`DELETE FROM records WHERE entity = ? AND id = ?`).run(op.entity, op.entity_id);
      }
    } else {
      const current = op.current ? (JSON.parse(op.current) as Rec) : null;
      this.db
        .prepare(`UPDATE outbox SET status = 'pending', error = NULL, current = NULL, base_version = ?, chained = 0 WHERE seq = ?`)
        .run(op.status === "conflict" && current ? current.version : op.base_version, op.seq);
    }
    this.emit();
    await this.flush();
  }

  private disposed = false;

  dispose() {
    this.disposed = true;
    if (this.probeTimer) clearTimeout(this.probeTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
  }

  // ── Reads ─────────────────────────────────────────────────────────────────

  private async read(r: Exclude<Route, { kind: "other" }>, path: string): Promise<ProxyResponse> {
    // Send queued writes first so the server's answer already includes them.
    if (this.hasPendingAny() && this.online) await this.flush();
    const res = await this.call("GET", path);
    this.noteReachability(res.status);
    if (ok(res.status)) this.ingest(r, res.body);
    else if (!transient(res.status)) return res; // 401, 404…: the server's answer stands.
    return this.serve(r) ?? res;
  }

  private ingest(r: Exclude<Route, { kind: "other" }>, body: unknown) {
    if (r.kind === "me") return this.kvSet("me", body);
    if (r.kind === "preferences") {
      if (!this.hasPendingFor("preferences", "me")) this.kvSet("preferences", body);
      return;
    }
    if (r.kind === "item") {
      if (!this.hasPendingFor(r.entity, r.id)) this.putRecord(r.entity, body as Rec, (body as Rec).version);
      return;
    }
    const list = body as Rec[];
    const protectedIds = this.queuedIds(r.entity);
    const seen = new Set(list.map((x) => x.id));
    const range = rangeOf(r.query);
    this.tx(() => {
      for (const rec of list) if (!protectedIds.has(rec.id)) this.putRecord(r.entity, rec, rec.version);
      // A full list is authoritative for its scope: anything missing was deleted elsewhere.
      for (const local of this.loadRecords(r.entity, true)) {
        if (seen.has(local.id) || protectedIds.has(local.id)) continue;
        if (range && !overlaps(local, range)) continue;
        this.db.prepare(`DELETE FROM records WHERE entity = ? AND id = ?`).run(r.entity, local.id);
      }
    });
  }

  private serve(r: Exclude<Route, { kind: "other" }>): ProxyResponse | null {
    if (r.kind === "me" || r.kind === "preferences") {
      const v = this.kvGet(r.kind);
      return v ? { status: 200, body: v } : null;
    }
    if (r.kind === "item") {
      const rec = this.getRecord(r.entity, r.id);
      return rec ? { status: 200, body: rec } : { status: 404, body: { error: "not_found", message: "Not found" } };
    }
    const range = rangeOf(r.query);
    const list = this.loadRecords(r.entity, false).filter((x) => !range || overlaps(x, range));
    return { status: 200, body: sortFor(r.entity, list) };
  }

  // ── Writes ────────────────────────────────────────────────────────────────

  private async write(
    entity: Entity,
    method: "POST" | "PATCH" | "DELETE",
    path: string,
    body: unknown,
    r?: Extract<Route, { kind: "item" }>,
  ): Promise<ProxyResponse> {
    // Go direct only if nothing is waiting ahead of this write: no pending replay anywhere (later
    // records may depend on earlier ones, e.g. a class created offline) and nothing queued for this record.
    if (!this.hasPendingAny() && !(r && this.hasPendingFor(entity, r.id))) {
      const res = await this.call(method, path, body);
      this.noteReachability(res.status);
      if (!transient(res.status)) {
        if (ok(res.status)) {
          if (method === "DELETE") this.db.prepare(`DELETE FROM records WHERE entity = ? AND id = ?`).run(entity, r!.id);
          else this.putRecord(entity, res.body as Rec, (res.body as Rec).version);
          this.markSynced();
        }
        return res;
      }
    }
    // Offline (or behind other queued changes, which must go first): apply locally and queue.
    const result = this.queueWrite(entity, method, body, r);
    void this.flush();
    return result;
  }

  private queueWrite(
    entity: Entity,
    method: "POST" | "PATCH" | "DELETE",
    body: unknown,
    r?: Extract<Route, { kind: "item" }>,
  ): ProxyResponse {
    const stamp = this.now().toISOString();
    if (method === "POST") {
      const input = body as Record<string, unknown> & { id: string };
      const rec = derive(entity, { ...DEFAULTS[entity], ...input, version: 1, createdAt: stamp, updatedAt: stamp }, input, this.now());
      this.tx(() => {
        this.putRecord(entity, rec as Rec, null);
        this.enqueue(entity, input.id, "POST", input, null, false);
      });
      return { status: 201, body: rec };
    }

    const id = r!.id;
    const current = this.getRecord(entity, id);
    if (!current) return { status: 404, body: { error: "not_found", message: "Not found" } };
    const baseVersion =
      method === "DELETE" ? Number(r!.query.get("baseVersion")) : Number((body as { baseVersion?: number }).baseVersion);
    if (baseVersion !== current.version) {
      // Same contract as the server: never apply an edit made against an outdated copy.
      return { status: 409, body: { error: "version_conflict", message: "This record changed. Review the latest version.", current } };
    }
    const chained = this.hasPendingFor(entity, id);
    const serverBase = chained ? null : baseVersion;

    if (method === "DELETE") {
      this.tx(() => {
        this.db.prepare(`UPDATE records SET deleted = 1 WHERE entity = ? AND id = ?`).run(entity, id);
        this.enqueue(entity, id, "DELETE", null, serverBase, chained);
      });
      return { status: 204, body: null };
    }

    const { baseVersion: _omit, ...patch } = body as Record<string, unknown>;
    const next = derive(entity, { ...current, ...patch, version: current.version + 1, updatedAt: stamp }, patch, this.now());
    this.tx(() => {
      this.putRecord(entity, next as Rec, this.serverVersion(entity, id));
      this.enqueue(entity, id, "PATCH", patch, serverBase, chained);
    });
    return { status: 200, body: next };
  }

  private async writePreferences(path: string, body: unknown): Promise<ProxyResponse> {
    if (!this.hasPendingAny() && !this.hasPendingFor("preferences", "me")) {
      const res = await this.call("PATCH", path, body);
      this.noteReachability(res.status);
      if (!transient(res.status)) {
        if (ok(res.status)) this.kvSet("preferences", res.body);
        return res;
      }
    }
    const current = this.kvGet<Rec>("preferences");
    if (!current) return { status: 0, body: null };
    // Preferences are last-write-wins on the server, so the queued patch carries no baseVersion.
    const { baseVersion: _omit, ...patch } = body as Record<string, unknown>;
    const next = { ...current, ...patch, version: current.version + 1, updatedAt: this.now().toISOString() };
    this.tx(() => {
      this.kvSet("preferences", next);
      this.enqueue("preferences", "me", "PATCH", patch, null, false);
    });
    void this.flush();
    return { status: 200, body: next };
  }

  // ── Replay ────────────────────────────────────────────────────────────────

  private flushPromise: Promise<void> | null = null;

  /**
   * Replays the outbox in order. Single-flight: concurrent callers share the running replay (which
   * re-runs if changes were queued meanwhile), so awaiting flush() always means "caught up".
   */
  flush(): Promise<void> {
    if (this.flushPromise) {
      this.flushAgain = true;
      return this.flushPromise;
    }
    if (!this.hasPendingAny()) return Promise.resolve();
    this.flushing = true;
    this.emit();
    this.flushPromise = (async () => {
      try {
        do {
          this.flushAgain = false;
          await this.replayOnce();
        } while (this.flushAgain && this.online && this.hasPendingAny());
      } finally {
        this.flushing = false;
        this.flushPromise = null;
        this.emit();
      }
    })();
    return this.flushPromise;
  }

  private async replayOnce() {
    const ops = this.db.prepare(`SELECT * FROM outbox ORDER BY seq`).all() as unknown as OpRow[];
    const lastVersion = new Map<string, number>();
    const blocked = new Set<string>();

    for (const op of ops) {
      const key = `${op.entity}:${op.entity_id}`;
      if (op.status !== "pending") {
        blocked.add(key); // later edits to this record wait for the user's decision
        continue;
      }
      if (blocked.has(key)) continue;

      let base = op.base_version;
      if (op.chained) {
        base = lastVersion.get(key) ?? this.serverVersion(op.entity as Entity, op.entity_id);
        if (base == null) {
          blocked.add(key); // the change it builds on has not reached the server yet
          continue;
        }
      }
      const patch = op.body ? (JSON.parse(op.body) as Record<string, unknown>) : null;
      const { path, body } = requestFor(op, patch, base);
      const res = await this.call(op.method, path, body);
      this.noteReachability(res.status);
      if (res.status === 401) return; // signed out; resumes after the next sign-in
      if (transient(res.status)) {
        // Stop and retry later, in order. Offline retries come from the probe; server errors from a timer.
        if (res.status !== 0) this.scheduleRetry();
        return;
      }

      const later = () => this.hasPendingFor(op.entity, op.entity_id, op.seq);
      const succeed = (rec: Rec | null) => {
        this.db.prepare(`DELETE FROM outbox WHERE seq = ?`).run(op.seq);
        if (op.entity === "preferences") {
          if (rec && !later()) this.kvSet("preferences", rec);
          return;
        }
        if (rec) {
          lastVersion.set(key, rec.version);
          if (later()) this.db.prepare(`UPDATE records SET server_version = ? WHERE entity = ? AND id = ?`).run(rec.version, op.entity, op.entity_id);
          else this.putRecord(op.entity as Entity, rec, rec.version);
        } else if (!later()) {
          this.db.prepare(`DELETE FROM records WHERE entity = ? AND id = ?`).run(op.entity, op.entity_id);
        }
      };

      if (ok(res.status)) {
        succeed(op.method === "DELETE" ? null : (res.body as Rec));
      } else if (res.status === 409) {
        const current = (res.body as { current?: Rec })?.current ?? null;
        if (op.method === "PATCH" && current && alreadyApplied(patch ?? {}, current)) {
          succeed(current); // the earlier attempt reached the server; only its response was lost
        } else {
          this.flag(op, "conflict", "Changed on another device while you were offline", current);
          if (current) this.putRecord(op.entity as Entity, current, current.version);
          blocked.add(key);
        }
      } else if (res.status === 404 && op.method === "DELETE") {
        succeed(null); // already gone
      } else {
        const message =
          res.status === 404
            ? "This was deleted on another device"
            : ((res.body as { message?: string })?.message ?? `Rejected by the server (${res.status})`);
        this.flag(op, "failed", message, null);
        blocked.add(key);
      }
      this.emit();
    }
    if (!this.hasPendingAny()) this.markSynced();
  }

  // ── Reachability ──────────────────────────────────────────────────────────

  /** Any HTTP response means the server is reachable; status 0 means the network failed. */
  private noteReachability(status: number) {
    if (status !== 0) {
      if (!this.online) {
        this.online = true;
        this.probeDelay = 2_000;
        this.emit();
        void this.flush();
      }
      return;
    }
    if (this.online) {
      this.online = false;
      this.emit();
    }
    this.scheduleProbe();
  }

  /** While offline, check periodically (2 s → 30 s backoff) whether the server is back. */
  private scheduleProbe() {
    if (this.probeTimer) return;
    this.probeTimer = setTimeout(async () => {
      this.probeTimer = null;
      const res = await this.call("GET", "/health");
      if (res.status === 0) {
        this.probeDelay = Math.min(this.probeDelay * 2, 30_000);
        this.scheduleProbe();
      } else {
        this.noteReachability(res.status);
      }
    }, this.probeDelay);
    (this.probeTimer as { unref?: () => void }).unref?.();
  }

  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private scheduleRetry() {
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.flush();
    }, 10_000);
    (this.retryTimer as { unref?: () => void }).unref?.();
  }

  private async passThrough(method: string, path: string, body?: unknown) {
    const res = await this.call(method, path, body);
    this.noteReachability(res.status);
    return res;
  }

  // ── Storage helpers ───────────────────────────────────────────────────────

  private tx(fn: () => void) {
    this.db.exec("BEGIN");
    try {
      fn();
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private putRecord(entity: Entity, rec: Rec, serverVersion: number | null) {
    this.db
      .prepare(
        `INSERT INTO records (entity, id, body, server_version, deleted) VALUES (?, ?, ?, ?, 0)
         ON CONFLICT(entity, id) DO UPDATE SET body = excluded.body, server_version = excluded.server_version, deleted = 0`,
      )
      .run(entity, rec.id, JSON.stringify(rec), serverVersion);
  }

  private getRecord(entity: string, id: string): Rec | null {
    const row = this.db.prepare(`SELECT body FROM records WHERE entity = ? AND id = ? AND deleted = 0`).get(entity, id) as
      | { body: string }
      | undefined;
    return row ? (JSON.parse(row.body) as Rec) : null;
  }

  private loadRecords(entity: Entity, includeDeleted: boolean): Rec[] {
    const rows = this.db
      .prepare(`SELECT body FROM records WHERE entity = ? ${includeDeleted ? "" : "AND deleted = 0"}`)
      .all(entity) as { body: string }[];
    return rows.map((r) => JSON.parse(r.body) as Rec);
  }

  private serverVersion(entity: string, id: string): number | null {
    const row = this.db.prepare(`SELECT server_version AS v FROM records WHERE entity = ? AND id = ?`).get(entity, id) as
      | { v: number | null }
      | undefined;
    return row?.v ?? null;
  }

  private enqueue(entity: string, id: string, method: string, body: unknown, base: number | null, chained: boolean) {
    this.db
      .prepare(`INSERT INTO outbox (entity, entity_id, method, body, base_version, chained, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(entity, id, method, body == null ? null : JSON.stringify(body), base, chained ? 1 : 0, this.now().toISOString());
    this.emit();
  }

  private flag(op: OpRow, kind: "conflict" | "failed", message: string, current: Rec | null) {
    this.db
      .prepare(`UPDATE outbox SET status = ?, error = ?, current = ? WHERE seq = ?`)
      .run(kind, message, current ? JSON.stringify(current) : null, op.seq);
  }

  private hasQueued(): boolean {
    return !!this.db.prepare(`SELECT 1 FROM outbox LIMIT 1`).get();
  }
  private hasPendingAny(): boolean {
    return !!this.db.prepare(`SELECT 1 FROM outbox WHERE status = 'pending' LIMIT 1`).get();
  }
  /** Any queued (pending, conflicted, or failed) change for a record, optionally after a given op. */
  private hasPendingFor(entity: string, id: string, afterSeq = 0): boolean {
    return !!this.db.prepare(`SELECT 1 FROM outbox WHERE entity = ? AND entity_id = ? AND seq > ? LIMIT 1`).get(entity, id, afterSeq);
  }
  private queuedIds(entity: Entity): Set<string> {
    const rows = this.db.prepare(`SELECT DISTINCT entity_id AS id FROM outbox WHERE entity = ?`).all(entity) as { id: string }[];
    return new Set(rows.map((r) => r.id));
  }

  private issues(): OfflineIssue[] {
    const rows = this.db.prepare(`SELECT * FROM outbox WHERE status != 'pending' ORDER BY seq`).all() as unknown as OpRow[];
    return rows.map((op) => {
      const current = op.current ? (JSON.parse(op.current) as Record<string, unknown>) : null;
      const local = op.entity === "preferences" ? null : this.recordAny(op.entity, op.entity_id);
      const mine = op.body ? (JSON.parse(op.body) as Record<string, unknown>) : op.method === "DELETE" ? { deleted: true } : {};
      const labelSrc = current ?? local ?? mine;
      return {
        opId: op.seq,
        kind: op.status as "conflict" | "failed",
        entity: op.entity,
        entityId: op.entity_id,
        label: String(labelSrc.title ?? labelSrc.name ?? op.entity),
        message: op.error ?? "",
        mine,
        current,
        queuedForRecord: Number(
          this.db.prepare(`SELECT COUNT(*) AS n FROM outbox WHERE entity = ? AND entity_id = ? AND seq >= ?`).get(op.entity, op.entity_id, op.seq)!.n,
        ),
      };
    });
  }

  private recordAny(entity: string, id: string): Record<string, unknown> | null {
    const row = this.db.prepare(`SELECT body FROM records WHERE entity = ? AND id = ?`).get(entity, id) as { body: string } | undefined;
    return row ? (JSON.parse(row.body) as Record<string, unknown>) : null;
  }

  private kvGet<T>(key: string): T | null {
    const row = this.db.prepare(`SELECT value FROM kv WHERE key = ?`).get(key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as T) : null;
  }
  private kvSet(key: string, value: unknown) {
    this.db.prepare(`INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, JSON.stringify(value));
  }

  private markSynced() {
    this.lastSyncedAt = this.now().toISOString();
    this.kvSet("lastSyncedAt", this.lastSyncedAt);
  }

  private emit() {
    this.onState(this.state());
  }
}

// ── Pure helpers ────────────────────────────────────────────────────────────

function ensureId(body: unknown) {
  const b = (body ?? {}) as Record<string, unknown>;
  return typeof b.id === "string" ? b : { ...b, id: randomUUID() };
}

/** Server-controlled fields the API would derive, mirrored so the offline view matches. */
function derive(entity: Entity, rec: Record<string, unknown>, changed: Record<string, unknown>, now: Date) {
  if (entity === "assignment" && "status" in changed) rec.completedAt = changed.status === "done" ? now.toISOString() : null;
  for (const k of ["dueAt", "startsAt", "endsAt"]) {
    if (typeof rec[k] === "string") rec[k] = new Date(rec[k] as string).toISOString();
  }
  return rec;
}

function requestFor(op: OpRow, patch: Record<string, unknown> | null, base: number | null) {
  if (op.entity === "preferences") return { path: "/v1/preferences", body: patch ?? {} };
  const collection = `/v1/${PATH_OF[op.entity as Entity]}`;
  if (op.method === "POST") return { path: collection, body: patch };
  if (op.method === "DELETE") return { path: `${collection}/${op.entity_id}?baseVersion=${base}`, body: undefined };
  return { path: `${collection}/${op.entity_id}`, body: { ...patch, baseVersion: base } };
}

/** True when the server's record already reflects every field of the queued patch. */
export function alreadyApplied(patch: Record<string, unknown>, current: Record<string, unknown>) {
  return Object.entries(patch).every(([k, v]) => {
    const c = current[k];
    if (typeof v === "string" && typeof c === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v)) return Date.parse(v) === Date.parse(c);
    return JSON.stringify(v ?? null) === JSON.stringify(c ?? null);
  });
}

function rangeOf(q: URLSearchParams) {
  const from = q.get("from");
  const to = q.get("to");
  return from || to ? { from: from ? Date.parse(from) : -Infinity, to: to ? Date.parse(to) : Infinity } : null;
}
function overlaps(rec: Record<string, unknown>, r: { from: number; to: number }) {
  return Date.parse(String(rec.endsAt)) >= r.from && Date.parse(String(rec.startsAt)) <= r.to;
}

/** Same ordering the API uses, so cached and live lists look identical. */
function sortFor(entity: Entity, list: Rec[]): Rec[] {
  const s = (k: string) => (a: Rec, b: Rec) => String(a[k] ?? "￿").localeCompare(String(b[k] ?? "￿"));
  const by = { class: [s("name")], assignment: [s("dueAt"), s("createdAt")], event: [s("startsAt")], note: [s("updatedAt")] }[entity];
  return [...list].sort((a, b) => {
    for (const cmp of by) {
      const d = cmp(a, b);
      if (d) return d;
    }
    return 0;
  });
}
