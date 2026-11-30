/** Pure logic of the AI engine: dates/timezones, matching, extraction validation, rules, parsers. */
import { describe, expect, it } from "vitest";
import { DEFAULT_AUTOMATION, decideFor } from "../src/ai/automation.ts";
import { finalizeExtraction, type ExtractContext } from "../src/ai/extract.ts";
import { matchClass, quoteAppears, titleSimilarity } from "../src/ai/text.ts";
import { addDays, isoWeekKey, localDate, referenceCalendar, zonedToUtc } from "../src/ai/time.ts";
import { htmlToText, parseMessage } from "../src/integrations/gmail.ts";
import { assertSafeFeedUrl, icsToFeedItems, parseIcs } from "../src/integrations/ics.ts";
import { extraction, item, NOW } from "./ai-helpers.ts";

const TZ = "America/Los_Angeles";
const CHEM = "11111111-1111-4111-8111-111111111111";
const ENG = "22222222-2222-4222-8222-222222222222";
const classes = [
  { id: CHEM, name: "Chemistry", code: "CHEM 101", instructor: "Ms. Alvarez" },
  { id: ENG, name: "English 10", code: null, instructor: "Mr. Okafor" },
];
const ctx = (text: string, extra: Partial<ExtractContext> = {}): ExtractContext => ({ sourceKind: "gmail_school", text, tz: TZ, now: NOW, classes, memory: "", ...extra });

describe("timezone handling", () => {
  it("converts local dates to UTC, defaulting deadlines to 23:59 local", () => {
    expect(zonedToUtc("2026-12-08", null, TZ).toISOString()).toBe("2026-12-09T07:59:00.000Z"); // PST = UTC-8
    expect(zonedToUtc("2026-07-01", "09:30", TZ).toISOString()).toBe("2026-07-01T16:30:00.000Z"); // PDT = UTC-7
    expect(zonedToUtc("2026-12-08", "08:00", "America/New_York").toISOString()).toBe("2026-12-08T13:00:00.000Z");
  });

  it("is correct across daylight-saving transitions", () => {
    // US DST starts 8 Mar 2026 02:00 and ends 1 Nov 2026 02:00.
    expect(zonedToUtc("2026-03-07", "12:00", TZ).toISOString()).toBe("2026-03-07T20:00:00.000Z");
    expect(zonedToUtc("2026-03-09", "12:00", TZ).toISOString()).toBe("2026-03-09T19:00:00.000Z");
    expect(zonedToUtc("2026-11-02", "00:00", TZ).toISOString()).toBe("2026-11-02T08:00:00.000Z");
  });

  it("derives the local calendar day of an instant, not the UTC day", () => {
    // 05:30 UTC on Dec 9 is still the evening of Dec 8 in Los Angeles.
    expect(localDate(new Date("2026-12-09T05:30:00Z"), TZ)).toBe("2026-12-08");
    expect(localDate(new Date("2026-12-09T05:30:00Z"), "Europe/London")).toBe("2026-12-09");
  });

  it("builds a reference calendar so relative dates resolve against real weekdays", () => {
    const cal = referenceCalendar("2026-11-30");
    expect(cal).toContain("2026-11-30 Monday (today)");
    expect(cal).toContain("2026-12-02 Wednesday");
    expect(cal).toContain("2026-12-07 Monday");
    expect(isoWeekKey("2026-11-30")).toBe("2026-W49");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("text matching", () => {
  it("matches the same assignment despite abbreviations and extra words", () => {
    expect(titleSimilarity("Chemistry worksheet", "Bonding WS")).toBeGreaterThan(0.4);
    expect(titleSimilarity("Unit 4 Test", "Chemistry Unit 4 test", new Set(["chemistry"]))).toBeGreaterThan(0.8);
  });
  it("treats different unit/chapter numbers as different items", () => {
    expect(titleSimilarity("Unit 4 test", "Unit 5 test")).toBeLessThanOrEqual(0.2);
  });
  it("identifies classes by name, code or instructor", () => {
    expect(matchClass("Reminder from CHEM 101: lab tomorrow", classes).classId).toBe(CHEM);
    expect(matchClass("Mr. Okafor says the essay is due Friday", classes).classId).toBe(ENG);
    expect(matchClass("Soccer practice moved", classes).classId).toBeNull();
  });
  it("checks that quoted evidence really appears in the source", () => {
    expect(quoteAppears("December 8", "The test will take place on  December 8.")).toBe(true);
    expect(quoteAppears("December 12", "The test will take place on December 8.")).toBe(false);
  });
});

describe("extraction validation (never trusting the model's output blindly)", () => {
  const email = "Our unit test covering ionic and covalent bonding will take place on December 8. Please review chapters 4 and 5.";

  it("keeps a date backed by the text and converts it in the user's timezone", () => {
    const fin = finalizeExtraction(
      extraction({ classId: CHEM, items: [item({ title: "Chemistry Unit Test", type: "exam", classId: CHEM, date: "2026-12-08", dateEvidence: "December 8", dateCertainty: "explicit", dateKind: "exam_date", topics: ["Ionic bonding", "Covalent bonding"], studyMaterial: ["Chapter 4", "Chapter 5"] })] }),
      ctx(email, { subject: "Chemistry Unit Test" }),
    );
    expect(fin.items[0]).toMatchObject({ type: "exam", dueDate: "2026-12-08", dueAt: "2026-12-09T07:59:00.000Z", dueCertainty: "confirmed", confidence: "high", requiresCalendarEntry: true, topics: ["Ionic bonding", "Covalent bonding"] });
  });

  it("drops a date the source doesn't contain (no invented dates)", () => {
    const fin = finalizeExtraction(extraction({ classId: CHEM, items: [item({ title: "Lab report", classId: CHEM, date: "2026-12-12", dateEvidence: "December 12", dateCertainty: "explicit" })] }), ctx("Lab report coming up soon."));
    expect(fin.items[0]).toMatchObject({ dueDate: null, dueAt: null, dueCertainty: "unknown", confidence: "low" });
    expect(fin.items[0]!.uncertainty).toMatch(/No date wording/);
  });

  it("rejects impossible dates and treats vague dates as tentative, never confirmed", () => {
    const fin = finalizeExtraction(
      extraction({
        classId: ENG,
        items: [
          item({ title: "Group project", type: "project", classId: ENG, dateCertainty: "none", uncertainty: "Due date hasn't been announced" }),
          item({ title: "Essay", classId: ENG, date: "2026-02-30", dateEvidence: "Feb 30", dateCertainty: "explicit" }),
          item({ title: "Reading", classId: ENG, date: "2026-12-04", dateEvidence: "sometime next week", dateCertainty: "ambiguous" }),
        ],
      }),
      ctx("Group project starts next week; due date hasn't been announced. Essay Feb 30. Reading sometime next week."),
    );
    expect(fin.items.map((i) => [i.dueDate, i.dueCertainty])).toEqual([[null, "unknown"], [null, "unknown"], ["2026-12-04", "tentative"]]);
    expect(fin.items[2]!.confidence).toBe("medium");
  });

  it("only accepts the user's own class ids, and falls back to the class page context", () => {
    const foreign = "99999999-9999-4999-8999-999999999999";
    const fin = finalizeExtraction(extraction({ classId: foreign, items: [item({ title: "Quiz", classId: foreign })] }), ctx("Quiz on Friday", { contextClassId: ENG }));
    expect(fin.classId).toBe(ENG);
    expect(fin.items[0]!.classId).toBe(ENG);
  });

  it("asks which class when it can't tell, and never files a guess as certain", () => {
    const fin = finalizeExtraction(extraction({ classId: null, classConfidence: "low", items: [item({ title: "Worksheet" })] }), ctx("Worksheet due Wednesday"));
    expect(fin.classId).toBeNull();
    expect(fin.classQuestion).toMatch(/class/i);
    expect(fin.items[0]!.confidence).toBe("medium");
  });

  it("returns no items for irrelevant content", () => {
    const fin = finalizeExtraction(extraction({ relevant: false, items: [item({ title: "50% off sale" })] }), ctx("Big sale this weekend"));
    expect(fin.items).toEqual([]);
  });
});

describe("automation rules", () => {
  const clear = { type: "assignment" as const, confidence: "high" as const, dueCertainty: "confirmed" as const, classId: CHEM, action: "new" as const };

  it("auto-applies clear items from trusted sources (Canvas, school Gmail)", () => {
    expect(decideFor(clear, "new", "canvas_ics", DEFAULT_AUTOMATION).kind).toBe("apply");
    expect(decideFor(clear, "new", "gmail_school", DEFAULT_AUTOMATION).kind).toBe("apply");
    expect(decideFor({ ...clear, action: "deadline_change" }, "deadline_change", "gmail_school", DEFAULT_AUTOMATION).kind).toBe("apply");
  });
  it("is conservative for the personal Gmail by default", () => {
    expect(decideFor(clear, "new", "gmail_main", DEFAULT_AUTOMATION).kind).toBe("review");
  });
  it("always asks for conflicts, tentative dates, unclear classes, cancellations, and medium confidence", () => {
    expect(decideFor(clear, "conflict", "canvas_ics", DEFAULT_AUTOMATION)).toMatchObject({ kind: "review", reason: "Sources disagree" });
    expect(decideFor({ ...clear, dueCertainty: "tentative" }, "new", "canvas_ics", DEFAULT_AUTOMATION).kind).toBe("review");
    expect(decideFor({ ...clear, classId: null }, "new", "canvas_ics", DEFAULT_AUTOMATION).kind).toBe("review");
    expect(decideFor({ ...clear, action: "cancellation" }, "new", "canvas_ics", DEFAULT_AUTOMATION).kind).toBe("review");
    expect(decideFor({ ...clear, confidence: "medium" }, "new", "gmail_school", DEFAULT_AUTOMATION).kind).toBe("review");
    expect(decideFor(clear, "possible_duplicate", "canvas_ics", DEFAULT_AUTOMATION).kind).toBe("review");
  });
  it("needs approval before an email moves a deadline the user entered", () => {
    expect(decideFor({ ...clear, action: "deadline_change" }, "deadline_change", "gmail_school", DEFAULT_AUTOMATION, "manual").kind).toBe("review");
  });
  it("respects per-source settings", () => {
    const cfg = structuredClone(DEFAULT_AUTOMATION);
    cfg.sources.gmail_school = { ...cfg.sources.gmail_school, minConfidence: "medium" };
    cfg.sources.canvas_ics = { ...cfg.sources.canvas_ics, mode: "off" };
    expect(decideFor({ ...clear, confidence: "medium" }, "new", "gmail_school", cfg).kind).toBe("apply");
    expect(decideFor(clear, "new", "canvas_ics", cfg).kind).toBe("ignore");
  });
});

describe("Canvas ICS parsing", () => {
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Instructure//Canvas//EN",
    "BEGIN:VEVENT",
    "UID:event-assignment-48213",
    "DTSTART;VALUE=DATE:20261203",
    "DTEND;VALUE=DATE:20261203",
    "SUMMARY:Bonding Worksheet [Chemistry]",
    "DESCRIPTION:Complete problems 1-20 on ionic\\, covalent bonds.\\nShow wor",
    " k.",
    "URL:https://powayusd.instructure.com/courses/1/assignments/48213",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:event-assignment-48300",
    "DTSTART:20261208T075900Z",
    "SUMMARY:Unit 4 Test [Chemistry]",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:event-calendar-event-9001",
    "DTSTART;TZID=America/Los_Angeles:20261202T150000",
    "DTEND;TZID=America/Los_Angeles:20261202T160000",
    "SUMMARY:Lab makeup session [Chemistry]",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:event-assignment-old",
    "DTSTART;VALUE=DATE:20250101",
    "SUMMARY:Ancient [Chemistry]",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  it("unfolds lines, unescapes text and reads all-day, UTC and TZID dates", () => {
    const ev = parseIcs(ics);
    expect(ev).toHaveLength(4);
    expect(ev[0]!.description).toBe("Complete problems 1-20 on ionic, covalent bonds.\nShow work.");
    const items = icsToFeedItems(ics, TZ, { from: new Date("2026-11-01"), to: new Date("2027-06-01") });
    expect(items.map((i) => [i.kind, i.title, i.courseName, i.allDay])).toEqual([
      ["assignment", "Bonding Worksheet", "Chemistry", true],
      ["assignment", "Unit 4 Test", "Chemistry", false],
      ["event", "Lab makeup session", "Chemistry", false],
    ]);
    expect(items[0]!.startsAt).toBe("2026-12-03T08:00:00.000Z"); // local midnight
    expect(items[2]!.startsAt).toBe("2026-12-02T23:00:00.000Z"); // 15:00 PST
  });

  it("refuses non-https and internal feed URLs (SSRF protection)", async () => {
    await expect(assertSafeFeedUrl("http://example.com/feed.ics")).rejects.toThrow(/https/);
    await expect(assertSafeFeedUrl("https://127.0.0.1/feed.ics")).rejects.toThrow(/isn't allowed/);
    await expect(assertSafeFeedUrl("https://192.168.1.10/feed.ics")).rejects.toThrow(/isn't allowed/);
    await expect(assertSafeFeedUrl("webcal://93.184.215.14/feed.ics")).resolves.toBeInstanceOf(URL);
  });
});

describe("Gmail parsing", () => {
  it("extracts headers and plain text, falling back to HTML converted to text", () => {
    const b64 = (s: string) => Buffer.from(s).toString("base64url");
    const m = parseMessage({
      id: "m1",
      threadId: "t1",
      internalDate: String(Date.parse("2026-11-30T16:00:00Z")),
      payload: {
        headers: [
          { name: "From", value: "Ms. Alvarez <alvarez@powayusd.com>" },
          { name: "Subject", value: "Chemistry Unit Test" },
        ],
        mimeType: "multipart/alternative",
        parts: [{ mimeType: "text/html", body: { data: b64("<p>Test on <b>December 8</b>.</p><p>Review ch&nbsp;4</p>") } }],
      },
    });
    expect(m).toMatchObject({ from: "Ms. Alvarez <alvarez@powayusd.com>", subject: "Chemistry Unit Test", body: "Test on December 8.\nReview ch 4" });
    expect(htmlToText("<script>x()</script>Hi &amp; bye")).toBe("Hi & bye");
  });
});
