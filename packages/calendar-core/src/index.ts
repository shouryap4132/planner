/**
 * Pure, framework-free calendar logic shared by every client.
 * All functions work in the runtime's local time zone (the user's device).
 */

export const MINUTES_PER_DAY = 1440;
const DAY_MS = 86_400_000;

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(d: Date, n: number): Date {
  // Calendar arithmetic (not +24h) so DST transitions keep local midnight.
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes(), d.getSeconds());
}

export function startOfWeek(d: Date, weekStartsOn: 0 | 1 = 0): Date {
  const day = startOfDay(d);
  const diff = (day.getDay() - weekStartsOn + 7) % 7;
  return addDays(day, -diff);
}

export function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export function weekDays(anchor: Date, weekStartsOn: 0 | 1 = 0): Date[] {
  const start = startOfWeek(anchor, weekStartsOn);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** Whole local days from `a` to `b` (positive when b is later). */
export function dayDiff(a: Date, b: Date): number {
  return Math.round((startOfDay(b).getTime() - startOfDay(a).getTime()) / DAY_MS);
}

export interface TimedItem {
  id: string;
  start: Date;
  end: Date;
}

export interface PositionedItem<T extends TimedItem> {
  item: T;
  /** Minutes from midnight, clamped to the day. */
  top: number;
  height: number;
  /** Column index within its overlap cluster and the cluster's column count. */
  column: number;
  columns: number;
}

/**
 * Lays out a single day's timed events into side-by-side columns where they overlap.
 * Greedy interval partitioning per cluster: O(n log n), stable, deterministic.
 */
export function layoutDay<T extends TimedItem>(items: T[], day: Date, minHeight = 15): PositionedItem<T>[] {
  const dayStart = startOfDay(day).getTime();
  const dayEnd = addDays(startOfDay(day), 1).getTime();
  const visible = items
    .filter((i) => i.end.getTime() > dayStart && i.start.getTime() < dayEnd)
    .map((item) => {
      const s = Math.max(item.start.getTime(), dayStart);
      const e = Math.min(item.end.getTime(), dayEnd);
      const top = (s - dayStart) / 60_000;
      const height = Math.max((e - s) / 60_000, minHeight);
      return { item, top, bottom: top + height };
    })
    .sort((a, b) => a.top - b.top || b.bottom - a.bottom || a.item.id.localeCompare(b.item.id));

  const out: PositionedItem<T>[] = [];
  let cluster: { entry: (typeof visible)[number]; column: number }[] = [];
  let columnEnds: number[] = [];
  let clusterEnd = -1;

  const flush = () => {
    for (const c of cluster) {
      out.push({ item: c.entry.item, top: c.entry.top, height: c.entry.bottom - c.entry.top, column: c.column, columns: columnEnds.length });
    }
    cluster = [];
    columnEnds = [];
  };

  for (const entry of visible) {
    if (entry.top >= clusterEnd) flush();
    let column = columnEnds.findIndex((end) => end <= entry.top);
    if (column === -1) column = columnEnds.push(entry.bottom) - 1;
    else columnEnds[column] = entry.bottom;
    cluster.push({ entry, column });
    clusterEnd = Math.max(clusterEnd, entry.bottom);
  }
  flush();
  return out;
}

export type DueBucket = "overdue" | "today" | "tomorrow" | "this_week" | "later" | "no_date";

/** Groups a due date relative to `now` for task lists and the dashboard. */
export function dueBucket(dueAt: Date | null, now: Date): DueBucket {
  if (!dueAt) return "no_date";
  if (dueAt.getTime() < now.getTime() && !isSameDay(dueAt, now)) return "overdue";
  const diff = dayDiff(now, dueAt);
  if (diff <= 0) return dueAt.getTime() < now.getTime() ? "overdue" : "today";
  if (diff === 1) return "tomorrow";
  if (diff < 7) return "this_week";
  return "later";
}

export const DUE_BUCKET_LABELS: Record<DueBucket, string> = {
  overdue: "Overdue",
  today: "Today",
  tomorrow: "Tomorrow",
  this_week: "Next 7 days",
  later: "Later",
  no_date: "No due date",
};

/** Snap minutes-from-midnight to an increment (default 15 min). */
export function snapMinutes(minutes: number, step = 15): number {
  return Math.min(MINUTES_PER_DAY - step, Math.max(0, Math.round(minutes / step) * step));
}

export function atMinutes(day: Date, minutes: number): Date {
  const d = startOfDay(day);
  d.setMinutes(minutes);
  return d;
}
