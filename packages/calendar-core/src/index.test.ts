import { describe, expect, it } from "vitest";
import { addDays, dueBucket, layoutDay, snapMinutes, startOfWeek, weekDays } from "./index.ts";

const at = (h: number, m = 0) => new Date(2026, 11, 2, h, m);
const ev = (id: string, s: Date, e: Date) => ({ id, start: s, end: e });

describe("weeks", () => {
  it("starts weeks on Sunday or Monday", () => {
    const wed = new Date(2026, 11, 2); // Wed Dec 2 2026
    expect(startOfWeek(wed, 0).getDate()).toBe(29); // Sun Nov 29
    expect(startOfWeek(wed, 1).getDate()).toBe(30); // Mon Nov 30
    expect(weekDays(wed).map((d) => d.getDay())).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("adds calendar days across a DST boundary keeping local midnight", () => {
    const d = addDays(new Date(2026, 2, 7), 1); // US DST starts Mar 8 2026
    expect([d.getDate(), d.getHours()]).toEqual([8, 0]);
  });
});

describe("layoutDay", () => {
  it("puts non-overlapping events in a single column", () => {
    const out = layoutDay([ev("a", at(9), at(10)), ev("b", at(10), at(11))], at(0));
    expect(out.map((p) => [p.item.id, p.column, p.columns])).toEqual([
      ["a", 0, 1],
      ["b", 0, 1],
    ]);
  });

  it("splits overlapping events into columns and reuses freed columns", () => {
    const out = layoutDay(
      [ev("a", at(9), at(11)), ev("b", at(9, 30), at(10)), ev("c", at(10), at(10, 30)), ev("d", at(13), at(14))],
      at(0),
    );
    const byId = Object.fromEntries(out.map((p) => [p.item.id, p]));
    expect(byId.a).toMatchObject({ column: 0, columns: 2, top: 540, height: 120 });
    expect(byId.b).toMatchObject({ column: 1, columns: 2 });
    expect(byId.c).toMatchObject({ column: 1, columns: 2 }); // reuses b's column
    expect(byId.d).toMatchObject({ column: 0, columns: 1 }); // separate cluster
  });

  it("clamps multi-day events to the visible day and enforces a minimum height", () => {
    const out = layoutDay([ev("x", new Date(2026, 11, 1, 22), at(1)), ev("tiny", at(12), at(12, 1))], at(0));
    expect(out[0]).toMatchObject({ top: 0, height: 60 });
    expect(out[1]!.height).toBe(15);
  });
});

describe("dueBucket", () => {
  const now = new Date(2026, 11, 2, 12, 0);
  it("classifies due dates relative to now", () => {
    expect(dueBucket(null, now)).toBe("no_date");
    expect(dueBucket(new Date(2026, 11, 1, 23, 59), now)).toBe("overdue");
    expect(dueBucket(new Date(2026, 11, 2, 9, 0), now)).toBe("overdue"); // earlier today
    expect(dueBucket(new Date(2026, 11, 2, 23, 59), now)).toBe("today");
    expect(dueBucket(new Date(2026, 11, 3, 8, 0), now)).toBe("tomorrow");
    expect(dueBucket(new Date(2026, 11, 8, 8, 0), now)).toBe("this_week");
    expect(dueBucket(new Date(2026, 11, 20), now)).toBe("later");
  });
});

it("snaps minutes to 15-minute steps within the day", () => {
  expect(snapMinutes(547)).toBe(540);
  expect(snapMinutes(553)).toBe(555);
  expect(snapMinutes(-20)).toBe(0);
  expect(snapMinutes(1439)).toBe(1425);
});
