/**
 * Desktop offline engine (packages/offline) exercised against the real API and database.
 * `net.down = true` simulates losing connectivity: requests fail before reaching the server.
 */
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { OfflineEngine, type ProxyResponse } from "@pc/offline";
import { setup, user } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  ctx = await setup();
}, 60_000);
afterAll(async () => ctx.close());

type U = Awaited<ReturnType<typeof user>>;

// Engines left offline keep reconnect-probe timers; stop them so they never outlive the test server.
const engines: OfflineEngine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
});

function device(u: U, db = new DatabaseSync(":memory:")) {
  const net = { down: false, loseNextResponse: false };
  const send = async (method: string, path: string, body?: unknown): Promise<ProxyResponse> => {
    if (net.down) return { status: 0, body: null };
    const res = await u.call(method as "GET", path, body, "desktop-test");
    if (net.loseNextResponse) {
      net.loseNextResponse = false; // the server processed it, but the reply never arrived
      return { status: 0, body: null };
    }
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  const engine = new OfflineEngine(db, send);
  engines.push(engine);
  return { engine, net, db, req: (m: string, p: string, b?: unknown) => engine.request(m, p, b) };
}

const titles = (list: unknown) => (list as { title: string }[]).map((x) => x.title);

describe("offline desktop engine", () => {
  it("treats a transport that throws as offline, without unhandled rejections", async () => {
    const engine = new OfflineEngine(new DatabaseSync(":memory:"), async () => {
      throw new Error("socket hang up");
    });
    engines.push(engine);
    expect((await engine.request("GET", "/v1/me")).status).toBe(0);
    expect(engine.state().online).toBe(false);
  });

  let u: U;
  beforeEach(async () => {
    u = await user(ctx.app);
  });

  it("serves cached data while offline", async () => {
    const d = device(u);
    await d.req("POST", "/v1/assignments", { title: "Read chapter 3" });
    await d.req("GET", "/v1/me");
    d.net.down = true;
    const list = await d.req("GET", "/v1/assignments");
    expect(list.status).toBe(200);
    expect(titles(list.body)).toEqual(["Read chapter 3"]);
    expect((await d.req("GET", "/v1/me")).status).toBe(200);
    expect(d.engine.state().online).toBe(false);
  });

  it("queues offline create → edit → complete and replays them as one record", async () => {
    const d = device(u);
    await d.req("GET", "/v1/assignments");
    d.net.down = true;

    const created = await d.req("POST", "/v1/assignments", { title: "Essay outline", dueAt: "2026-12-04T23:59:00Z" });
    expect(created.status).toBe(201);
    const a = created.body as { id: string; version: number };
    const edited = await d.req("PATCH", `/v1/assignments/${a.id}`, { title: "Essay outline v2", baseVersion: 1 });
    const done = await d.req("PATCH", `/v1/assignments/${a.id}`, { status: "done", baseVersion: 2 });
    expect(edited.status).toBe(200);
    expect(done.body).toMatchObject({ status: "done", version: 3 });
    expect(d.engine.state().pending).toBe(3);
    // The offline view already reflects the changes.
    expect(titles((await d.req("GET", "/v1/assignments")).body)).toEqual(["Essay outline v2"]);
    // Nothing reached the server yet.
    expect((await u.call("GET", "/v1/assignments")).json()).toEqual([]);

    d.net.down = false;
    await d.engine.flush();
    expect(d.engine.state()).toMatchObject({ pending: 0, issues: [] });
    const server = (await u.call("GET", "/v1/assignments")).json();
    expect(server).toHaveLength(1);
    // Three replayed changes (create, edit, complete), each version-checked against the previous.
    expect(server[0]).toMatchObject({ id: a.id, title: "Essay outline v2", status: "done", version: 3 });
    expect(server[0].completedAt).not.toBeNull();
  });

  it("keeps queued changes across an app restart", async () => {
    const db = new DatabaseSync(":memory:");
    const first = device(u, db);
    await first.req("GET", "/v1/classes");
    first.net.down = true;
    await first.req("POST", "/v1/classes", { name: "Biology" });
    first.engine.dispose();

    const second = device(u, db); // same SQLite file, new process
    expect(second.engine.state().pending).toBe(1);
    await second.engine.flush();
    expect((await u.call("GET", "/v1/classes")).json().map((c: { name: string }) => c.name)).toEqual(["Biology"]);
  });

  it("does not duplicate a create whose response was lost", async () => {
    const d = device(u);
    d.net.loseNextResponse = true;
    const res = await d.req("POST", "/v1/assignments", { title: "Lab report" });
    expect(res.status).toBe(201); // answered locally, queued for replay
    expect(d.engine.state().pending).toBe(1);
    await d.engine.flush();
    expect(d.engine.state().pending).toBe(0);
    expect((await u.call("GET", "/v1/assignments")).json()).toHaveLength(1);
  });

  it("treats a replayed edit that already landed as success, not a conflict", async () => {
    const d = device(u);
    const a = (await d.req("POST", "/v1/assignments", { title: "Quiz prep" })).body as { id: string };
    d.net.loseNextResponse = true;
    await d.req("PATCH", `/v1/assignments/${a.id}`, { title: "Quiz prep (ch 4)", baseVersion: 1 });
    await d.engine.flush();
    expect(d.engine.state()).toMatchObject({ pending: 0, issues: [] });
    expect((await u.call("GET", `/v1/assignments/${a.id}`)).json()).toMatchObject({ title: "Quiz prep (ch 4)", version: 2 });
  });

  it("flags a conflict when the record changed on another device, and keeps my change until I decide", async () => {
    const d = device(u);
    const a = (await d.req("POST", "/v1/assignments", { title: "Project proposal" })).body as { id: string };
    d.net.down = true;
    await d.req("PATCH", `/v1/assignments/${a.id}`, { title: "Proposal (desktop, offline)", baseVersion: 1 });
    // Meanwhile on the web:
    await u.call("PATCH", `/v1/assignments/${a.id}`, { title: "Proposal (web)", baseVersion: 1 });

    d.net.down = false;
    await d.engine.flush();
    const [issue] = d.engine.state().issues;
    expect(issue).toMatchObject({ kind: "conflict", mine: { title: "Proposal (desktop, offline)" }, current: { title: "Proposal (web)" } });
    // The web edit was not overwritten; the desktop shows the latest server version meanwhile.
    expect((await u.call("GET", `/v1/assignments/${a.id}`)).json().title).toBe("Proposal (web)");

    // User chooses "keep mine": rebased on the current version and applied.
    await d.engine.resolve(issue!.opId, "retry");
    expect(d.engine.state()).toMatchObject({ pending: 0, issues: [] });
    expect((await u.call("GET", `/v1/assignments/${a.id}`)).json()).toMatchObject({ title: "Proposal (desktop, offline)", version: 3 });
  });

  it("discarding a conflict keeps the other device's version", async () => {
    const d = device(u);
    const a = (await d.req("POST", "/v1/assignments", { title: "Reading" })).body as { id: string };
    d.net.down = true;
    await d.req("PATCH", `/v1/assignments/${a.id}`, { title: "Mine", baseVersion: 1 });
    await d.req("PATCH", `/v1/assignments/${a.id}`, { priority: "high", baseVersion: 2 });
    await u.call("PATCH", `/v1/assignments/${a.id}`, { title: "Theirs", baseVersion: 1 });
    d.net.down = false;
    await d.engine.flush();
    const [issue] = d.engine.state().issues;
    expect(issue!.queuedForRecord).toBe(2); // the discard will tell the user it covers both edits
    await d.engine.resolve(issue!.opId, "discard");
    expect(d.engine.state()).toMatchObject({ pending: 0, issues: [] });
    expect(titles((await d.req("GET", "/v1/assignments")).body)).toEqual(["Theirs"]);
  });

  it("reports an offline edit to something deleted elsewhere instead of dropping it", async () => {
    const d = device(u);
    const a = (await d.req("POST", "/v1/assignments", { title: "Old task" })).body as { id: string };
    d.net.down = true;
    await d.req("PATCH", `/v1/assignments/${a.id}`, { title: "Old task, edited", baseVersion: 1 });
    await u.call("DELETE", `/v1/assignments/${a.id}?baseVersion=1`);
    d.net.down = false;
    await d.engine.flush();
    expect(d.engine.state().issues).toEqual([
      expect.objectContaining({ kind: "failed", message: "This was deleted on another device", mine: { title: "Old task, edited" } }),
    ]);
  });

  it("replays dependent creates in order (class, then an assignment in that class)", async () => {
    const d = device(u);
    await d.req("GET", "/v1/classes");
    d.net.down = true;
    const c = (await d.req("POST", "/v1/classes", { name: "Physics" })).body as { id: string };
    await d.req("POST", "/v1/assignments", { title: "Problem set 5", classId: c.id });
    d.net.down = false;
    await d.engine.flush();
    expect(d.engine.state().issues).toEqual([]);
    expect((await u.call("GET", "/v1/assignments")).json()[0].classId).toBe(c.id);
  });

  it("queues offline deletes and theme changes", async () => {
    const d = device(u);
    const e = (await d.req("POST", "/v1/events", { title: "Club", startsAt: "2026-12-03T22:00:00Z", endsAt: "2026-12-03T23:00:00Z" }))
      .body as { id: string };
    await d.req("GET", "/v1/preferences");
    d.net.down = true;
    expect((await d.req("DELETE", `/v1/events/${e.id}?baseVersion=1`)).status).toBe(204);
    expect((await d.req("PATCH", "/v1/preferences", { theme: "dark" })).body).toMatchObject({ theme: "dark" });
    expect((await d.req("GET", "/v1/events?from=2026-12-01T00:00:00Z&to=2026-12-07T00:00:00Z")).body).toEqual([]);
    d.net.down = false;
    await d.engine.flush();
    expect((await u.call("GET", "/v1/events")).json()).toEqual([]);
    expect((await u.call("GET", "/v1/preferences")).json().theme).toBe("dark");
  });

  it("refuses a local edit based on an outdated copy, like the server does", async () => {
    const d = device(u);
    const a = (await d.req("POST", "/v1/assignments", { title: "x" })).body as { id: string };
    d.net.down = true;
    await d.req("PATCH", `/v1/assignments/${a.id}`, { title: "y", baseVersion: 1 });
    const stale = await d.req("PATCH", `/v1/assignments/${a.id}`, { title: "z", baseVersion: 1 });
    expect(stale.status).toBe(409);
    expect(d.engine.state().pending).toBe(1);
  });

  it("drops records deleted on another device from the cache on the next sync", async () => {
    const d = device(u);
    const a = (await d.req("POST", "/v1/assignments", { title: "Gone soon" })).body as { id: string };
    await u.call("DELETE", `/v1/assignments/${a.id}?baseVersion=1`);
    await d.req("GET", "/v1/assignments");
    d.net.down = true;
    expect((await d.req("GET", "/v1/assignments")).body).toEqual([]);
  });
});
