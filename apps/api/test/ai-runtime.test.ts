/** Background jobs, Claude tool calling, chat, briefings, and the Gmail connector (Google API stubbed). */
import Anthropic from "@anthropic-ai/sdk";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { aiJobs, aiToolCalls, assignments, calendarEvents, captures, emails, externalSources, notifications, oauthStates } from "@pc/database";
import { DEFAULT_AUTOMATION, decideFor } from "../src/ai/automation.ts";
import { generateBriefing } from "../src/ai/briefing.ts";
import type { GoogleTokens } from "../src/integrations/gmail.ts";
import { TOOL_NAMES } from "../src/ai/tools.ts";
import { extraction, fail, item, json, NOW, ScriptedLlm, text, toolCalls } from "./ai-helpers.ts";
import { setup, user } from "./helpers.ts";

const TZ = "America/Los_Angeles";
const llm = new ScriptedLlm();
let clock = NOW;
const google: Record<string, (url: URL, init?: RequestInit) => Response> = {};
const fakeFetch = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const handler = Object.entries(google).find(([prefix]) => `${url.origin}${url.pathname}`.startsWith(prefix))?.[1];
  return handler ? handler(url, init) : new Response("{}", { status: 404 });
}) as typeof fetch;

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  ctx = await setup({ GOOGLE_CLIENT_ID: "client-id.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "test-secret", PUBLIC_URL: "https://planner.example.test" }, { llm, now: () => clock, fetch: fakeFetch });
}, 60_000);
afterAll(async () => ctx.close());

type U = Awaited<ReturnType<typeof user>>;
let u: U;
let chem: string;
beforeEach(async () => {
  // The worker is global: start each test with an empty queue and script so nothing leaks between tests.
  llm.reset();
  await ctx.db.delete(aiJobs);
  clock = NOW;
  u = await user(ctx.app);
  chem = (await u.call("POST", "/v1/classes", { name: "Chemistry", instructor: "Ms. Alvarez" })).json().id;
});
const engine = () => ctx.app.ai;
const run = async () => {
  for (let i = 0; i < 5; i++) if (!(await engine().runDue(20))) break;
};
const rateLimited = () => Object.assign(new Error("429 rate_limit_error"), { retryable: true });

describe("background jobs", () => {
  it("is idempotent: the same item key is only ever queued once", async () => {
    const a = await engine().enqueue(u.id, "briefing", "briefing:daily:test", { kind: "daily" });
    const b = await engine().enqueue(u.id, "briefing", "briefing:daily:test", { kind: "daily" });
    expect([a.created, b.created]).toEqual([true, false]);
    expect((await ctx.db.select().from(aiJobs).where(eq(aiJobs.userId, u.id))).length).toBe(1);
  });

  it("retries transient failures with backoff, then succeeds without duplicating work", async () => {
    llm.push(fail(rateLimited()), json(extraction({ classId: chem, items: [] })));
    const id = (await u.call("POST", "/v1/ai/captures", { text: "Covered stoichiometry.", classId: chem })).json().id;
    await engine().runDue(10);
    let [job] = await ctx.db.select().from(aiJobs).where(eq(aiJobs.userId, u.id));
    expect(job).toMatchObject({ status: "failed", attempts: 1, lastError: "429 rate_limit_error" });
    expect(job!.runAt.getTime()).toBe(NOW.getTime() + 30_000);
    await engine().runDue(10); // not due yet
    expect((await ctx.db.select().from(aiJobs).where(eq(aiJobs.id, job!.id)))[0]!.attempts).toBe(1);
    clock = new Date(NOW.getTime() + 31_000);
    await engine().runDue(10);
    [job] = await ctx.db.select().from(aiJobs).where(eq(aiJobs.id, job!.id));
    expect(job).toMatchObject({ status: "succeeded", attempts: 2 });
    expect((await u.call("GET", `/v1/ai/captures/${id}`)).json().status).toBe("ready");
  });

  it("gives up on permanent errors, tells the user, and can be retried safely", async () => {
    llm.push(fail(new Anthropic.BadRequestError(400, { error: { type: "invalid_request_error", message: "bad" } }, "400 bad request", new Headers())));
    const id = (await u.call("POST", "/v1/ai/captures", { text: "We had a lab today.", classId: chem })).json().id;
    await run();
    const [job] = await ctx.db.select().from(aiJobs).where(eq(aiJobs.userId, u.id));
    expect(job!.status).toBe("dead");
    expect((await u.call("GET", `/v1/ai/captures/${id}`)).json()).toMatchObject({ status: "failed" });
    const n = await ctx.db.select().from(notifications).where(and(eq(notifications.userId, u.id), eq(notifications.kind, "job_failed")));
    expect(n).toHaveLength(1);

    llm.push(json(extraction({ classId: chem, items: [] })));
    expect((await u.call("POST", `/v1/ai/jobs/${job!.id}/retry`)).statusCode).toBe(200);
    await run();
    expect((await u.call("GET", `/v1/ai/captures/${id}`)).json().status).toBe("ready");
    expect((await u.call("POST", `/v1/ai/jobs/${job!.id}/retry`)).statusCode).toBe(400); // succeeded jobs can't be re-run
  });

  it("gives up after the maximum attempts", async () => {
    llm.fallback = fail(rateLimited());
    await u.call("POST", "/v1/ai/captures", { text: "Quiz review today.", classId: chem });
    for (let i = 0; i < 6; i++) {
      await engine().runDue(10);
      clock = new Date(clock.getTime() + 3_600_000);
    }
    llm.fallback = null;
    const [job] = await ctx.db.select().from(aiJobs).where(eq(aiJobs.userId, u.id));
    expect(job).toMatchObject({ status: "dead", attempts: 5 });
  });

  it("recovers a job left 'running' by a crashed worker", async () => {
    llm.push(json(extraction({ classId: chem, items: [] })));
    await u.call("POST", "/v1/ai/captures", { text: "Notes from today.", classId: chem });
    await ctx.db.update(aiJobs).set({ status: "running", lockedAt: new Date(NOW.getTime() - 11 * 60_000) }).where(eq(aiJobs.userId, u.id));
    await run();
    expect((await ctx.db.select().from(aiJobs).where(eq(aiJobs.userId, u.id)))[0]!.status).toBe("succeeded");
  });

  it("processes an email once even if it is queued again under another key", async () => {
    const [src] = await ctx.db.insert(externalSources).values({ userId: u.id, kind: "gmail_school", label: "School", status: "connected" }).returning();
    const [mail] = await ctx.db.insert(emails).values({ userId: u.id, sourceId: src!.id, externalId: "dup1", fromAddress: "Ms. Alvarez <a@school.org>", subject: "Quiz", body: "Chemistry quiz on December 4.", receivedAt: NOW }).returning();
    llm.push(json(extraction({ classId: chem, items: [item({ title: "Chemistry quiz", type: "quiz", classId: chem, date: "2026-12-04", dateEvidence: "December 4", dateCertainty: "explicit" })] })));
    const payload = { sourceKind: "gmail_school", sourceId: src!.id, externalId: "gmail:dup1", kind: "email", emailId: mail!.id };
    await engine().enqueue(u.id, "process_item", "k1", payload);
    await engine().enqueue(u.id, "process_item", "k2", payload);
    await run();
    expect((await ctx.db.select().from(assignments).where(eq(assignments.userId, u.id))).length).toBe(1);
    expect(llm.requests.filter((r) => JSON.stringify(r.messages).includes("Chemistry quiz on December 4")).length).toBe(1);
  });
});

describe("Claude tool calling", () => {
  it("exposes every tool from the brief", () => {
    for (const name of ["search_calendar", "get_event", "create_event", "update_event", "delete_event", "find_available_time", "detect_conflicts", "search_assignments", "create_assignment", "update_assignment", "complete_assignment", "search_classes", "get_class_details", "save_class_notes", "search_class_notes", "get_upcoming_deadlines", "search_emails", "get_email_details", "get_recent_emails", "search_email_by_class", "analyze_academic_update", "reconcile_sources", "summarize_week", "generate_daily_briefing", "prioritize_tasks", "identify_missing_information"])
      expect(TOOL_NAMES).toContain(name);
  });

  it("chains tools against real data, executes the action, logs every call and reports what was done", async () => {
    await u.call("POST", "/v1/assignments", { title: "Unit 4 test", kind: "exam", classId: chem, dueAt: "2026-12-07T16:00:00Z" });
    llm.push(
      toolCalls({ name: "search_assignments", input: { query: "test" } }, { name: "find_available_time", input: { from: "2026-12-05", to: "2026-12-05", minutes: 120 } }),
      toolCalls({ name: "create_event", input: { title: "Study: Chemistry unit 4", date: "2026-12-05", startTime: "10:00", durationMinutes: 120, category: "study", classId: chem } }),
      text("Added a two-hour chemistry study session on Saturday Dec 5 at 10:00."),
    );
    const res = await u.call("POST", "/v1/ai/chat", { message: "Add a two-hour study session for chemistry on Saturday morning." });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.reply.text).toContain("Saturday Dec 5");
    expect(body.actions).toEqual([expect.objectContaining({ tool: "create_event", ok: true, summary: 'Added "Study: Chemistry unit 4" on 2026-12-05 at 10:00' })]);

    const [ev] = await ctx.db.select().from(calendarEvents).where(eq(calendarEvents.userId, u.id));
    expect(ev).toMatchObject({ title: "Study: Chemistry unit 4", category: "study", classId: chem, allDay: false });
    expect(ev!.startsAt.toISOString()).toBe("2026-12-05T18:00:00.000Z");
    expect(ev!.endsAt.toISOString()).toBe("2026-12-05T20:00:00.000Z");

    // Claude received the real search results in the next turn.
    const second = JSON.stringify(llm.requests.at(-2)!.messages.at(-1));
    expect(second).toContain("Unit 4 test");
    expect(second).toContain("2026-12-07 08:00");
    const first = llm.requests.at(-3)!;
    expect(first.tools!.length).toBe(TOOL_NAMES.length);
    expect(JSON.stringify(first.messages.at(-1))).toContain("Monday 2026-11-30");
    const calls = await ctx.db.select().from(aiToolCalls).where(eq(aiToolCalls.userId, u.id));
    expect(calls.map((c) => [c.tool, c.ok]).sort()).toEqual([["create_event", true], ["find_available_time", true], ["search_assignments", true]]);
  });

  it("validates tool input and returns errors to Claude instead of acting", async () => {
    llm.push(toolCalls({ name: "create_assignment", input: { title: "", dueDate: "next friday" } }), text("I couldn't create that."));
    await u.call("POST", "/v1/ai/chat", { message: "add it" });
    const result = JSON.stringify(llm.requests.at(-1)!.messages.at(-1));
    expect(result).toContain("\"is_error\":true");
    expect(result).toContain("Invalid input");
    expect(await ctx.db.select().from(assignments).where(eq(assignments.userId, u.id))).toEqual([]);
    const [call] = await ctx.db.select().from(aiToolCalls).where(eq(aiToolCalls.userId, u.id));
    expect(call).toMatchObject({ tool: "create_assignment", ok: false });
  });

  it("only touches the signed-in user's data", async () => {
    const other = await user(ctx.app);
    const theirs = (await other.call("POST", "/v1/assignments", { title: "Their essay" })).json();
    llm.push(toolCalls({ name: "complete_assignment", input: { id: theirs.id } }, { name: "get_email_details", input: { id: theirs.id } }), text("Not found."));
    await u.call("POST", "/v1/ai/chat", { message: "finish my essay" });
    expect(JSON.stringify(llm.requests.at(-1)!.messages.at(-1))).toMatch(/No such assignment[\s\S]*No such email/);
    expect((await other.call("GET", `/v1/assignments/${theirs.id}`)).json().status).toBe("todo");
  });

  it("turns deletions into approval requests; nothing is deleted until approved", async () => {
    const ev = (await u.call("POST", "/v1/events", { title: "Club meeting", startsAt: "2026-12-02T23:00:00Z", endsAt: "2026-12-03T00:00:00Z" })).json();
    llm.push(toolCalls({ name: "delete_event", input: { id: ev.id, reason: "User asked to remove it" } }), text("That deletion is waiting for your approval in the inbox."));
    const res = (await u.call("POST", "/v1/ai/chat", { message: "Delete my club meeting" })).json();
    expect(res.actions[0]).toMatchObject({ tool: "delete_event", pending: true });
    expect((await u.call("GET", `/v1/events/${ev.id}`)).statusCode).toBe(200);
    const [review] = (await u.call("GET", "/v1/ai/review")).json();
    expect(review).toMatchObject({ kind: "approval", title: 'Delete "Club meeting" (2026-12-02)' });
    await u.call("POST", `/v1/ai/review/${review.id}`, { decision: "approve" });
    expect((await u.call("GET", `/v1/events/${ev.id}`)).statusCode).toBe(404);
  });

  it("won't schedule over an existing commitment without consent", async () => {
    await u.call("POST", "/v1/events", { title: "Work shift", startsAt: "2026-12-05T18:00:00Z", endsAt: "2026-12-05T22:00:00Z" });
    llm.push(toolCalls({ name: "create_event", input: { title: "Study", date: "2026-12-05", startTime: "11:00", durationMinutes: 60 } }), text("You have a work shift then. Want a different time?"));
    await u.call("POST", "/v1/ai/chat", { message: "Study Saturday at 11" });
    expect(JSON.stringify(llm.requests.at(-1)!.messages.at(-1))).toContain("overlaps existing events");
    expect((await ctx.db.select().from(calendarEvents).where(eq(calendarEvents.userId, u.id))).length).toBe(1);
  });

  it("keeps the conversation, and a failed turn leaves history valid for the next one", async () => {
    llm.push(text("Hi! How can I help?"));
    const first = (await u.call("POST", "/v1/ai/chat", { message: "hello" })).json();
    llm.push(toolCalls({ name: "search_classes", input: {} }), fail(new Error("socket hang up")));
    const broken = (await u.call("POST", "/v1/ai/chat", { conversationId: first.conversationId, message: "what classes do I have?" })).json();
    expect(broken.reply.text).toMatch(/something went wrong.*Nothing was changed/);
    llm.push(text("You have Chemistry."));
    await u.call("POST", "/v1/ai/chat", { conversationId: first.conversationId, message: "try again" });
    const sent = llm.requests.at(-1)!.messages;
    // Strict user/assistant alternation and no orphaned tool calls in the replayed history.
    expect(sent.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
    expect(JSON.stringify(sent)).not.toContain("tool_use");
    const shown = (await u.call("GET", `/v1/ai/conversations/${first.conversationId}/messages`)).json();
    expect(shown.map((m: { text: string }) => m.text)).toEqual(["hello", "Hi! How can I help?", "what classes do I have?", expect.stringMatching(/went wrong/), "try again", "You have Chemistry."]);
  });
});

describe("briefings and prioritization", () => {
  beforeEach(async () => {
    await u.call("POST", "/v1/assignments", { title: "Lab write-up", classId: chem, dueAt: "2026-12-01T07:59:00Z" }); // due tonight (Nov 30 local)
    await u.call("POST", "/v1/assignments", { title: "Unit 4 test", kind: "exam", classId: chem, dueAt: "2026-12-03T16:00:00Z" });
    await u.call("POST", "/v1/assignments", { title: "Read ch 7", kind: "reading", dueAt: "2026-12-10T07:59:00Z" });
    await u.call("POST", "/v1/events", { title: "Chemistry lecture", classId: chem, startsAt: "2026-11-30T21:00:00Z", endsAt: "2026-11-30T22:00:00Z" });
  });

  it("builds the daily briefing from actual records, and Claude only narrates those facts", async () => {
    llm.push(text("Today: Chemistry lecture at 1pm. Lab write-up is due tonight. Unit 4 test Thursday."));
    const b = (await u.call("POST", "/v1/ai/briefings", { kind: "daily" })).json();
    expect(b.content.schedule.map((e: { title: string }) => e.title)).toEqual(["Chemistry lecture"]);
    expect(b.content.dueToday.map((a: { title: string }) => a.title)).toEqual(["Lab write-up"]);
    expect(b.content.exams.map((a: { title: string }) => a.title)).toEqual(["Unit 4 test"]);
    expect(b.content.priorities[0].title).toBe("Lab write-up");
    expect(b.narrative).toContain("Lab write-up");
    const facts = JSON.stringify(llm.requests.at(-1)!.messages);
    expect(facts).toContain("Unit 4 test");
    expect(b.content.dueSoon.map((a: { title: string }) => a.title)).not.toContain("Read ch 7"); // outside the 3-day window
    expect((await u.call("GET", "/v1/ai/briefings/latest?kind=daily")).json().id).toBe(b.id);
  });

  it("does not re-notify (or re-ask Claude) when nothing changed", async () => {
    llm.push(text("Briefing one."));
    const r1 = await generateBriefing(ctx.db, llm, u.id, "daily", NOW, TZ, { notify: true });
    const calls = llm.requests.length;
    const r2 = await generateBriefing(ctx.db, llm, u.id, "daily", new Date(NOW.getTime() + 60_000), TZ, { notify: true });
    expect([r1.changed, r2.changed]).toEqual([true, false]);
    expect(llm.requests.length).toBe(calls);
    const n = await ctx.db.select().from(notifications).where(and(eq(notifications.userId, u.id), eq(notifications.kind, "briefing")));
    expect(n).toHaveLength(1);
  });

  it("weekly briefing covers deadlines and proposes study sessions only in free time", async () => {
    llm.push(text("Your week."));
    const b = (await u.call("POST", "/v1/ai/briefings", { kind: "weekly" })).json();
    expect(b.content.dueSoon.map((a: { title: string }) => a.title)).toContain("Read ch 7");
    for (const s of b.content.studyPlan) {
      expect(s.title).toBe("Study: Unit 4 test");
      expect(new Date(s.startsAt).getTime()).toBeLessThan(new Date("2026-12-03T16:00:00Z").getTime());
    }
    expect(b.content.studyPlan.length).toBeGreaterThan(0);
    expect((await ctx.db.select().from(calendarEvents).where(eq(calendarEvents.userId, u.id))).length).toBe(1); // nothing added
  });

  it("ranks work by stored facts and flags overloaded days", async () => {
    for (const t of ["A", "B"]) await u.call("POST", "/v1/assignments", { title: `Essay ${t}`, dueAt: "2026-12-10T07:59:00Z" });
    const p = (await u.call("GET", "/v1/ai/priorities")).json();
    expect(p.items[0]).toMatchObject({ title: "Lab write-up", bucket: "urgent" });
    expect(p.items.find((i: { title: string }) => i.title === "Unit 4 test")).toMatchObject({ bucket: "soon" });
    expect(p.overloadedDays).toEqual([{ date: "2026-12-09", count: 3 }]);
  });

  it("sends one reminder per deadline, on schedule", async () => {
    await u.call("PATCH", "/v1/ai/automation", { briefings: { daily: { enabled: false }, weekly: { enabled: false } } });
    await engine().schedule();
    await engine().schedule();
    const due = await ctx.db.select().from(notifications).where(and(eq(notifications.userId, u.id), eq(notifications.kind, "due_soon")));
    expect(due.map((d) => d.title)).toEqual(["Due soon: Lab write-up"]);
  });

  it("adds study sessions automatically only when enabled, once, and never over existing events", async () => {
    llm.fallback = text("Briefing.");
    await engine().enqueue(u.id, "briefing", "b-off", { kind: "weekly" });
    await run();
    expect((await ctx.db.select().from(calendarEvents).where(eq(calendarEvents.userId, u.id))).length).toBe(1); // only the lecture

    await u.call("PATCH", "/v1/ai/automation", { autoScheduleStudy: true });
    await engine().enqueue(u.id, "briefing", "b-on", { kind: "weekly" });
    await engine().enqueue(u.id, "briefing", "b-on-again", { kind: "weekly" });
    await run();
    const evs = await ctx.db.select().from(calendarEvents).where(eq(calendarEvents.userId, u.id));
    const study = evs.filter((e) => e.category === "study");
    expect(study.length).toBeGreaterThan(0);
    expect(new Set(study.map((e) => e.startsAt.toISOString())).size).toBe(study.length); // no duplicates
    const lecture = evs.find((e) => e.title === "Chemistry lecture")!;
    for (const st of study) expect(st.startsAt < lecture.endsAt && lecture.startsAt < st.endsAt).toBe(false);
    llm.fallback = null;
  });

  it("queues the scheduled daily briefing once", async () => {
    await engine().schedule();
    await engine().schedule();
    const jobs = await ctx.db.select().from(aiJobs).where(and(eq(aiJobs.userId, u.id), eq(aiJobs.kind, "briefing")));
    expect(jobs.map((j) => j.idempotencyKey)).toEqual(["briefing:daily:2026-11-30"]);
  });
});

describe("Gmail connector (Google API stubbed at the HTTP layer)", () => {
  const b64 = (s: string) => Buffer.from(s).toString("base64url");
  beforeEach(() => {
    for (const k of Object.keys(google)) delete google[k];
    google["https://oauth2.googleapis.com/token"] = () => Response.json({ access_token: "ya29.fresh", expires_in: 3600 });
    google["https://gmail.googleapis.com/gmail/v1/users/me/profile"] = () => Response.json({ emailAddress: "student@school.example", historyId: "5000" });
    google["https://gmail.googleapis.com/gmail/v1/users/me/messages/m42"] = () =>
      Response.json({
        id: "m42",
        threadId: "t42",
        internalDate: String(NOW.getTime()),
        labelIds: ["INBOX"],
        payload: { headers: [{ name: "From", value: "Ms. Alvarez <alvarez@school.example>" }, { name: "Subject", value: "Quiz Friday" }], mimeType: "text/plain", body: { data: b64("Chemistry quiz this Friday, December 4.") } },
      });
    google["https://gmail.googleapis.com/gmail/v1/users/me/messages"] = (url) => {
      expect(url.searchParams.get("q")).toContain("newer_than:14d");
      return Response.json({ messages: [{ id: "m42" }] });
    };
  });

  it("starts OAuth with PKCE and a one-time state bound to the user", async () => {
    const res = await u.call("POST", "/v1/integrations/google/start", { kind: "gmail_school" });
    const url = new URL(res.json().url);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/gmail.readonly");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe("https://planner.example.test/v1/integrations/google/callback");
    const [state] = await ctx.db.select().from(oauthStates).where(eq(oauthStates.userId, u.id));
    expect(state!.state).toBe(url.searchParams.get("state"));
  });

  it("rejects a callback with an unknown state", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/v1/integrations/google/callback?code=abc&state=forged" });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain("expired");
  });

  it("completes OAuth, stores tokens encrypted, syncs new mail and runs it through the pipeline", async () => {
    google["https://oauth2.googleapis.com/token"] = (_u, init) => {
      const form = new URLSearchParams(String(init?.body));
      if (form.get("grant_type") === "authorization_code") {
        expect(form.get("code_verifier")).toBeTruthy();
        return Response.json({ access_token: "ya29.first", refresh_token: "1//refresh", expires_in: 3600 });
      }
      return Response.json({ access_token: "ya29.fresh", expires_in: 3600 });
    };
    const start = new URL((await u.call("POST", "/v1/integrations/google/start", { kind: "gmail_school" })).json().url);
    const cb = await ctx.app.inject({ method: "GET", url: `/v1/integrations/google/callback?code=authcode&state=${start.searchParams.get("state")}` });
    expect(cb.statusCode).toBe(200);
    expect(cb.body).toContain("student@school.example is connected");

    const [src] = await ctx.db.select().from(externalSources).where(eq(externalSources.userId, u.id));
    expect(src).toMatchObject({ kind: "gmail_school", status: "connected" });
    expect(src!.encryptedCredentials).not.toContain("refresh");
    expect(engine().secrets.open<GoogleTokens>(src!.encryptedCredentials!)).toMatchObject({ refreshToken: "1//refresh", account: "student@school.example" });

    llm.push(json(extraction({ classId: chem, items: [item({ title: "Chemistry quiz", type: "quiz", classId: chem, date: "2026-12-04", dateEvidence: "Friday, December 4", dateCertainty: "explicit" })] })));
    await run();
    const [mail] = await ctx.db.select().from(emails).where(eq(emails.userId, u.id));
    expect(mail).toMatchObject({ subject: "Quiz Friday", relevant: true, classId: chem });
    const [a] = await ctx.db.select().from(assignments).where(eq(assignments.userId, u.id));
    expect(a).toMatchObject({ title: "Chemistry quiz", kind: "quiz", source: "gmail_school" });
    const conns = (await u.call("GET", "/v1/integrations")).json();
    expect(conns).toEqual([expect.objectContaining({ kind: "gmail_school", account: "student@school.example", status: "connected" })]);
    expect(JSON.stringify(conns)).not.toContain("1//refresh");
    expect((await ctx.db.select().from(externalSources).where(eq(externalSources.id, src!.id)))[0]!.syncCursor).toBe("5000");
  });

  it("marks the connection for re-authorization when Google revokes access", async () => {
    const tokens: GoogleTokens = { refreshToken: "1//revoked", accessToken: null, expiresAt: 0, account: "x@school.example" };
    const [src] = await ctx.db.insert(externalSources).values({ userId: u.id, kind: "gmail_school", label: "School", status: "connected", encryptedCredentials: engine().secrets.seal(tokens) }).returning();
    google["https://oauth2.googleapis.com/token"] = () => Response.json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, { status: 400 });
    await engine().enqueue(u.id, "sync_source", "s-revoked", { sourceId: src!.id });
    await run();
    const [after] = await ctx.db.select().from(externalSources).where(eq(externalSources.id, src!.id));
    expect(after).toMatchObject({ status: "reauth_required", lastError: "Token has been expired or revoked." });
    const n = await ctx.db.select().from(notifications).where(and(eq(notifications.userId, u.id), eq(notifications.kind, "sync_error")));
    expect(n).toHaveLength(1);
  });
});

describe("rules not covered elsewhere", () => {
  it("a cancellation of an existing item is never applied as a mere link", () => {
    expect(decideFor({ type: "assignment", confidence: "high", dueCertainty: "confirmed", classId: "c", action: "cancellation" }, "duplicate", "canvas_ics", DEFAULT_AUTOMATION).kind).toBe("review");
  });
  it("captures are stored per user", async () => {
    expect(await ctx.db.select().from(captures).where(eq(captures.userId, u.id))).toEqual([]);
  });
});
