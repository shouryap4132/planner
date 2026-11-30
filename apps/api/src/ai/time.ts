/**
 * Timezone-correct date handling. Academic dates are calendar dates in the user's timezone
 * ("due Wednesday"), stored as UTC instants. All conversions go through Intl, so DST is handled.
 */

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const isValidDate = (s: string | null | undefined): s is string => {
  const m = s ? DATE_RE.exec(s) : null;
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  return d.getUTCFullYear() === +m[1]! && d.getUTCMonth() === +m[2]! - 1 && d.getUTCDate() === +m[3]!;
};
export const isValidTime = (s: string | null | undefined): s is string => !!s && TIME_RE.test(s);

const partsCache = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string) {
  let f = partsCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    });
    partsCache.set(tz, f);
  }
  return f;
}

export function isValidTimeZone(tz: string) {
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

/** Wall-clock fields of an instant in a timezone. */
export function zonedParts(instant: Date, tz: string) {
  const p = Object.fromEntries(formatter(tz).formatToParts(instant).map((x) => [x.type, x.value]));
  return {
    year: +p.year!,
    month: +p.month!,
    day: +p.day!,
    hour: +p.hour!,
    minute: +p.minute!,
    second: +p.second!,
    weekday: p.weekday as string,
  };
}

/** Offset (ms) of the timezone from UTC at the given instant. */
function offsetAt(instant: Date, tz: string) {
  const p = zonedParts(instant, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** Converts a local date (+ optional time, default end of day 23:59) in `tz` to a UTC instant. */
export function zonedToUtc(date: string, time: string | null, tz: string): Date {
  if (!isValidDate(date)) throw new Error(`Invalid date: ${date}`);
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  const [h, mi] = (isValidTime(time) ? time : "23:59").split(":").map(Number) as [number, number];
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  // Two passes settle the offset on both sides of a DST transition.
  let ts = guess - offsetAt(new Date(guess), tz);
  ts = guess - offsetAt(new Date(ts), tz);
  return new Date(ts);
}

/** The local calendar date (YYYY-MM-DD) of an instant in `tz`. */
export function localDate(instant: Date, tz: string): string {
  const p = zonedParts(instant, tz);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

export function localTime(instant: Date, tz: string): string {
  const p = zonedParts(instant, tz);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekdayOf(date: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Start (inclusive) and end (exclusive) UTC instants of a local day. */
export function dayBounds(date: string, tz: string) {
  return { start: zonedToUtc(date, "00:00", tz), end: zonedToUtc(addDays(date, 1), "00:00", tz) };
}

/** ISO week key such as 2026-W49 for the week containing `date`. */
export function isoWeekKey(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** Whole days from `a` to `b` (local dates). */
export function daysBetween(a: string, b: string) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** A two-week reference calendar so relative phrases ("next Monday") resolve against real dates. */
export function referenceCalendar(today: string): string {
  const lines: string[] = [];
  for (let i = -7; i <= 21; i++) {
    const d = addDays(today, i);
    lines.push(`${d} ${WEEKDAYS[weekdayOf(d)]}${i === 0 ? " (today)" : i === 1 ? " (tomorrow)" : ""}`);
  }
  return lines.join("\n");
}
