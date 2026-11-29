import { dayDiff } from "@pc/calendar-core";

const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const monthDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const full = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });

export const fmtTime = (d: Date) => time.format(d);
export const fmtMonthDay = (d: Date) => monthDay.format(d);
export const fmtWeekday = (d: Date) => weekday.format(d);
export const fmtFullDate = (d: Date) => full.format(d);

/** "Today 5:00 PM", "Tomorrow", "Fri 9:00 AM", "Dec 14" — compact and human. */
export function fmtDue(iso: string | null, now = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  const diff = dayDiff(now, d);
  const hasTime = !(d.getHours() === 23 && d.getMinutes() === 59);
  const t = hasTime ? ` ${fmtTime(d)}` : "";
  if (diff === 0) return `Today${t}`;
  if (diff === 1) return `Tomorrow${t}`;
  if (diff === -1) return `Yesterday${t}`;
  if (diff > 1 && diff < 7) return `${fmtWeekday(d)}${t}`;
  return fmtMonthDay(d);
}

/** Value for <input type="datetime-local"> in local time. */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fromLocalInput(v: string): string | null {
  return v ? new Date(v).toISOString() : null;
}

export function greeting(now = new Date()) {
  const h = now.getHours();
  return h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}
