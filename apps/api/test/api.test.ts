import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WEB_ORIGIN, setup, user } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  ctx = await setup();
}, 60_000);
afterAll(async () => ctx.close());

describe("authentication", () => {
  it("rejects unauthenticated access to user data", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/v1/assignments" });
    expect(res.statusCode).toBe(401);
  });

  it("web login sets an httpOnly cookie and does not return the token", async () => {
    const u = await user(ctx.app);
    const res = await ctx.app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { email: u.email, password: "correct horse battery", client: "web" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).not.toHaveProperty("token");
    const cookie = res.cookies.find((c) => c.name === "pc_session");
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe("Lax");

    const me = await ctx.app.inject({ method: "GET", url: "/v1/me", cookies: { pc_session: cookie!.value } });
    expect(me.json().user.email).toBe(u.email);
  });

  it("rejects wrong passwords and unknown emails with the same error", async () => {
    const u = await user(ctx.app);
    const wrong = await ctx.app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { email: u.email, password: "nope-nope-nope" },
    });
    const unknown = await ctx.app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { email: "nobody@example.test", password: "nope-nope-nope" },
    });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json().error).toBe(unknown.json().error);
  });

  it("blocks cookie-authenticated writes from untrusted origins (CSRF)", async () => {
    const u = await user(ctx.app);
    const login = await ctx.app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { email: u.email, password: "correct horse battery" },
    });
    const cookies = { pc_session: login.cookies.find((c) => c.name === "pc_session")!.value };
    const evil = await ctx.app.inject({
      method: "POST",
      url: "/v1/classes",
      cookies,
      headers: { origin: "https://evil.example" },
      payload: { name: "Injected" },
    });
    expect(evil.statusCode).toBe(403);
    const good = await ctx.app.inject({
      method: "POST",
      url: "/v1/classes",
      cookies,
      headers: { origin: WEB_ORIGIN },
      payload: { name: "Chemistry" },
    });
    expect(good.statusCode).toBe(201);
  });

  it("logout revokes the session", async () => {
    const u = await user(ctx.app);
    expect((await u.call("POST", "/v1/auth/logout")).statusCode).toBe(204);
    expect((await u.call("GET", "/v1/me")).statusCode).toBe(401);
  });

  it("rate-limits login attempts", async () => {
    const limited = await setup({ AUTH_RATE_LIMIT_PER_MIN: "3" });
    const attempt = () =>
      limited.app.inject({
        method: "POST",
        url: "/v1/auth/login",
        payload: { email: "x@example.test", password: "guess-guess" },
      });
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await attempt()).statusCode);
    expect(codes).toEqual([401, 401, 401, 429]);
    await limited.close();
  });

  it("limits registration to the email allowlist when one is set", async () => {
    const invite = await setup({ REGISTRATION_EMAILS: "Me@School.edu, other@example.test" });
    const reg = (email: string) =>
      invite.app.inject({
        method: "POST",
        url: "/v1/auth/register",
        payload: { email, password: "correct horse battery", displayName: "X" },
      });
    expect((await reg("stranger@example.test")).statusCode).toBe(403);
    expect((await reg("me@school.edu")).statusCode).toBe(201);
    await invite.close();
  });

  it("can disable registration", async () => {
    const locked = await setup({ ALLOW_REGISTRATION: "false" });
    const res = await locked.app.inject({
      method: "POST",
      url: "/v1/auth/register",
      payload: { email: "x@example.test", password: "correct horse battery", displayName: "X" },
    });
    expect(res.statusCode).toBe(403);
    await locked.close();
  });
});

describe("user isolation", () => {
  it("never exposes or modifies another user's records", async () => {
    const alice = await user(ctx.app, "Alice");
    const bob = await user(ctx.app, "Bob");
    const cls = (await alice.call("POST", "/v1/classes", { name: "Alice Chem" })).json();
    const a = (await alice.call("POST", "/v1/assignments", { title: "Worksheet", classId: cls.id })).json();

    expect((await bob.call("GET", "/v1/assignments")).json()).toEqual([]);
    expect((await bob.call("GET", `/v1/assignments/${a.id}`)).statusCode).toBe(404);
    expect((await bob.call("PATCH", `/v1/assignments/${a.id}`, { title: "x", baseVersion: 1 })).statusCode).toBe(404);
    expect((await bob.call("DELETE", `/v1/assignments/${a.id}?baseVersion=1`)).statusCode).toBe(404);
    // Cannot attach own records to someone else's class.
    const steal = await bob.call("POST", "/v1/assignments", { title: "Mine", classId: cls.id });
    expect(steal.statusCode).toBe(400);
    // Change feed is per user.
    expect((await bob.call("GET", "/v1/sync/changes?since=0")).json().changes).toEqual([]);
    expect((await alice.call("GET", `/v1/assignments/${a.id}`)).json().title).toBe("Worksheet");
  });
});

describe("records, versions, and conflicts", () => {
  it("creates, updates with versioning, and soft-deletes", async () => {
    const u = await user(ctx.app);
    const created = await u.call("POST", "/v1/assignments", {
      title: "Lab report",
      dueAt: "2026-12-02T23:59:00-08:00",
      priority: "high",
    });
    expect(created.statusCode).toBe(201);
    const a = created.json();
    expect(a).toMatchObject({ version: 1, status: "todo", source: "manual", dueAt: "2026-12-03T07:59:00.000Z" });

    const done = (await u.call("PATCH", `/v1/assignments/${a.id}`, { status: "done", baseVersion: 1 })).json();
    expect(done.version).toBe(2);
    expect(done.completedAt).not.toBeNull();

    const del = await u.call("DELETE", `/v1/assignments/${a.id}?baseVersion=2`);
    expect(del.statusCode).toBe(204);
    expect((await u.call("GET", "/v1/assignments")).json()).toEqual([]);
  });

  it("returns 409 with the current record instead of overwriting a newer edit", async () => {
    const u = await user(ctx.app);
    const a = (await u.call("POST", "/v1/assignments", { title: "Essay" })).json();
    // Desktop edits first…
    expect((await u.call("PATCH", `/v1/assignments/${a.id}`, { title: "Essay draft", baseVersion: 1 })).statusCode).toBe(200);
    // …then web, still holding version 1, tries to edit.
    const stale = await u.call("PATCH", `/v1/assignments/${a.id}`, { title: "Essay final", baseVersion: 1 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "version_conflict", current: { title: "Essay draft", version: 2 } });
    // A stale delete is also refused.
    expect((await u.call("DELETE", `/v1/assignments/${a.id}?baseVersion=1`)).statusCode).toBe(409);
  });

  it("a partial edit never resets fields it did not mention (regression)", async () => {
    const u = await user(ctx.app);
    const a = (await u.call("POST", "/v1/assignments", { title: "Midterm", kind: "exam", priority: "high", status: "in_progress" })).json();
    const a2 = (await u.call("PATCH", `/v1/assignments/${a.id}`, { title: "Midterm (room 12)", baseVersion: 1 })).json();
    expect(a2).toMatchObject({ title: "Midterm (room 12)", kind: "exam", priority: "high", status: "in_progress" });

    const done = (await u.call("POST", "/v1/assignments", { title: "Worksheet" })).json();
    await u.call("PATCH", `/v1/assignments/${done.id}`, { status: "done", baseVersion: 1 });
    const renamed = (await u.call("PATCH", `/v1/assignments/${done.id}`, { title: "Worksheet 2", baseVersion: 2 })).json();
    expect(renamed).toMatchObject({ status: "done" });
    expect(renamed.completedAt).not.toBeNull();

    const e = (await u.call("POST", "/v1/events", {
      title: "Exam",
      category: "exam",
      allDay: true,
      startsAt: "2026-12-04T08:00:00Z",
      endsAt: "2026-12-04T09:00:00Z",
    })).json();
    expect((await u.call("PATCH", `/v1/events/${e.id}`, { title: "Final", baseVersion: 1 })).json()).toMatchObject({ category: "exam", allDay: true });

    const c = (await u.call("POST", "/v1/classes", { name: "Bio", color: "#E0699B" })).json();
    expect((await u.call("PATCH", `/v1/classes/${c.id}`, { name: "AP Bio", baseVersion: 1 })).json().color).toBe("#E0699B");

    const n = (await u.call("POST", "/v1/notes", { title: "Notes", body: "Mitochondria" })).json();
    expect((await u.call("PATCH", `/v1/notes/${n.id}`, { title: "Cell notes", baseVersion: 1 })).json().body).toBe("Mitochondria");
  });

  it("validates input", async () => {
    const u = await user(ctx.app);
    expect((await u.call("POST", "/v1/assignments", { title: "" })).statusCode).toBe(400);
    expect((await u.call("POST", "/v1/assignments", { title: "x", status: "hacked" })).statusCode).toBe(400);
    const badEvent = await u.call("POST", "/v1/events", {
      title: "Backwards",
      startsAt: "2026-12-01T10:00:00Z",
      endsAt: "2026-12-01T09:00:00Z",
    });
    expect(badEvent.statusCode).toBe(400);
    // Server-controlled fields cannot be injected.
    const a = (await u.call("POST", "/v1/assignments", { title: "x" })).json();
    expect((await u.call("PATCH", `/v1/assignments/${a.id}`, { baseVersion: 1, version: 99 })).statusCode).toBe(400);
  });

  it("filters events by date range (overlap)", async () => {
    const u = await user(ctx.app);
    const mk = (title: string, s: string, e: string) => u.call("POST", "/v1/events", { title, startsAt: s, endsAt: e });
    await mk("Before", "2026-11-30T08:00:00Z", "2026-11-30T09:00:00Z");
    await mk("Spanning", "2026-11-30T23:00:00Z", "2026-12-01T01:00:00Z");
    await mk("Inside", "2026-12-01T10:00:00Z", "2026-12-01T11:00:00Z");
    await mk("After", "2026-12-03T10:00:00Z", "2026-12-03T11:00:00Z");
    const res = await u.call("GET", "/v1/events?from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z");
    expect(res.json().map((e: { title: string }) => e.title)).toEqual(["Spanning", "Inside"]);
  });
});

describe("offline replay safety", () => {
  it("accepts client-chosen ids and treats a replayed create as idempotent", async () => {
    const u = await user(ctx.app);
    const id = crypto.randomUUID();
    const first = await u.call("POST", "/v1/assignments", { id, title: "Made offline" });
    expect(first.statusCode).toBe(201);
    expect(first.json().id).toBe(id);
    const replay = await u.call("POST", "/v1/assignments", { id, title: "Made offline" });
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toMatchObject({ id, version: 1 });
    expect((await u.call("GET", "/v1/assignments")).json()).toHaveLength(1);
  });

  it("refuses ids owned by another user without revealing them", async () => {
    const alice = await user(ctx.app);
    const bob = await user(ctx.app);
    const id = crypto.randomUUID();
    await alice.call("POST", "/v1/classes", { id, name: "Alice only" });
    const res = await bob.call("POST", "/v1/classes", { id, name: "Hijack" });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain("Alice only");
    expect((await alice.call("GET", `/v1/classes/${id}`)).json().name).toBe("Alice only");
  });

  it("does not allow changing a record's id through a patch", async () => {
    const u = await user(ctx.app);
    const a = (await u.call("POST", "/v1/assignments", { title: "x" })).json();
    const res = await u.call("PATCH", `/v1/assignments/${a.id}`, { id: crypto.randomUUID(), baseVersion: 1 });
    expect(res.statusCode).toBe(400);
  });
});

describe("cross-device sync", () => {
  it("a change made on one client appears in the other client's change feed", async () => {
    const u = await user(ctx.app);
    const start = (await u.call("GET", "/v1/sync/changes?since=0")).json().latestSeq;
    const a = (await u.call("POST", "/v1/assignments", { title: "From desktop" }, "desktop-1")).json();
    await u.call("PATCH", `/v1/assignments/${a.id}`, { title: "Edited on web", baseVersion: 1 }, "web-1");

    const feed = (await u.call("GET", `/v1/sync/changes?since=${start}`)).json();
    expect(feed.changes.map((c: { originClientId: string }) => c.originClientId)).toEqual(["desktop-1", "web-1"]);
    expect(feed.changes.every((c: { entityId: string }) => c.entityId === a.id)).toBe(true);
    expect(feed.latestSeq).toBe(feed.changes[1].seq);
    expect((await u.call("GET", `/v1/sync/changes?since=${feed.latestSeq}`)).json().changes).toEqual([]);
  });

  it("pushes changes to subscribed clients through the realtime hub", async () => {
    const u = await user(ctx.app);
    const received: unknown[] = [];
    const off = ctx.app.hub.subscribe(u.id, (c) => received.push(c));
    await u.call("POST", "/v1/classes", { name: "Physics" }, "web-1");
    off();
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ entity: "class", op: "upsert", originClientId: "web-1" });
  });

  it("theme preference syncs and defaults to system", async () => {
    const u = await user(ctx.app);
    const prefs = (await u.call("GET", "/v1/preferences")).json();
    expect(prefs.theme).toBe("system");
    const updated = (await u.call("PATCH", "/v1/preferences", { theme: "dark" })).json();
    expect(updated).toMatchObject({ theme: "dark", version: prefs.version + 1 });
    expect((await u.call("PATCH", "/v1/preferences", { theme: "neon" })).statusCode).toBe(400);
    const feed = (await u.call("GET", "/v1/sync/changes?since=0")).json();
    expect(feed.changes.at(-1)).toMatchObject({ entity: "preferences" });
  });
});
