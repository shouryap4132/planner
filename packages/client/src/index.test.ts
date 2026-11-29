import { describe, expect, it, vi } from "vitest";
import type { ChangeDTO } from "@pc/shared-types";
import { ApiError, NetworkError, SyncEngine, createApi, createSseParser, type StreamEvent } from "./index.ts";

const change = (seq: number, origin: string | null = null): ChangeDTO => ({
  seq,
  entity: "assignment",
  entityId: `a${seq}`,
  op: "upsert",
  originClientId: origin,
  at: new Date().toISOString(),
});

describe("createApi", () => {
  it("maps 409 responses to conflict errors carrying the current record", async () => {
    const api = createApi({
      request: async () => ({ status: 409, body: { error: "version_conflict", message: "x", current: { id: "1" } } }),
    });
    const err = await api.assignments.update("1", { title: "t" }, 1).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.isConflict).toBe(true);
    expect(err.body.current).toEqual({ id: "1" });
  });

  it("distinguishes network failures from server errors", async () => {
    const api = createApi({ request: async () => Promise.reject(new TypeError("fetch failed")) });
    await expect(api.me()).rejects.toBeInstanceOf(NetworkError);
  });

  it("sends baseVersion with updates and deletes", async () => {
    const request = vi.fn(async () => ({ status: 200, body: {} }));
    const api = createApi({ request });
    await api.classes.update("c1", { name: "Bio" }, 3);
    await api.classes.remove("c1", 4);
    expect(request.mock.calls).toEqual([
      ["PATCH", "/v1/classes/c1", { name: "Bio", baseVersion: 3 }],
      ["DELETE", "/v1/classes/c1?baseVersion=4", undefined],
    ]);
  });
});

describe("createSseParser", () => {
  it("parses frames split across chunks and ignores comments", () => {
    const events: StreamEvent[] = [];
    const feed = createSseParser((e) => events.push(e));
    feed('event: hello\ndata: {"latestSeq":4}\n\n: ping\n\nevent: cha');
    feed(`nge\ndata: ${JSON.stringify(change(5))}\n\n`);
    expect(events).toEqual([
      { type: "hello", latestSeq: 4 },
      { type: "change", change: change(5) },
    ].map((e) => (e.type === "change" ? { ...e, change: { ...e.change, at: expect.any(String) } } : e)));
  });
});

describe("SyncEngine", () => {
  it("catches up from the change feed after connecting, then applies pushed changes once", async () => {
    let handlers!: { onEvent: (e: StreamEvent) => void; onError: () => void };
    const source = { open: (h: typeof handlers) => ((handlers = h), { close() {} }) };
    const api = createApi({
      request: async (_m, path) => ({
        status: 200,
        body: path.includes("since=2") ? { changes: [change(3), change(4)], latestSeq: 4 } : { changes: [], latestSeq: 0 },
      }),
    });
    const received: number[] = [];
    const states: string[] = [];
    const engine = new SyncEngine(api, source, "me", (cs) => received.push(...cs.map((c) => c.seq)), (s) => states.push(s));
    engine.start(2);
    handlers.onEvent({ type: "hello", latestSeq: 4 });
    await vi.waitFor(() => expect(received).toEqual([3, 4]));
    handlers.onEvent({ type: "change", change: change(4) }); // duplicate, ignored
    handlers.onEvent({ type: "change", change: change(5, "me") });
    expect(received).toEqual([3, 4, 5]);
    expect(engine.seq).toBe(5);
    expect(engine.isOwn(change(5, "me"))).toBe(true);
    expect(states).toContain("live");
    engine.stop();
  });

  it("reconnects with backoff after a stream error", async () => {
    vi.useFakeTimers();
    let opens = 0;
    let handlers!: { onEvent: (e: StreamEvent) => void; onError: () => void };
    const source = { open: (h: typeof handlers) => (opens++, (handlers = h), { close() {} }) };
    const api = createApi({ request: async () => ({ status: 200, body: { changes: [], latestSeq: 0 } }) });
    const states: string[] = [];
    const engine = new SyncEngine(api, source, "me", () => {}, (s) => states.push(s));
    engine.start();
    handlers.onError();
    expect(states.at(-1)).toBe("reconnecting");
    await vi.advanceTimersByTimeAsync(31_000);
    expect(opens).toBe(2);
    engine.stop();
    vi.useRealTimers();
  });
});
