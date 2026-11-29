import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { addDays, atMinutes, isSameDay, layoutDay, snapMinutes, startOfWeek, weekDays } from "@pc/calendar-core";
import type { AssignmentDTO, CalendarEventDTO, ClassDTO } from "@pc/shared-types";
import { Button, Card, cn } from "@pc/ui";
import { useComposer } from "../components/editors.tsx";
import { useAssignments, useClasses, useEventRange } from "../data/queries.ts";
import { fmtMonthDay, fmtTime, fmtWeekday } from "../lib/format.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";

const HOUR_PX = 52;

export function Calendar() {
  const wide = useMediaQuery("(min-width: 768px)");
  const [anchor, setAnchor] = useState(() => new Date());
  const weekStart = useMemo(() => startOfWeek(anchor, 0), [anchor]);
  const weekEnd = useMemo(() => addDays(weekStart, 7), [weekStart]);
  const days = useMemo(() => weekDays(anchor, 0), [anchor]);
  const events = useEventRange(weekStart, weekEnd);
  const assignments = useAssignments();
  const classes = useClasses();
  const composer = useComposer();
  const classById = useMemo(() => new Map(classes.data?.map((c) => [c.id, c])), [classes.data]);

  const label =
    weekStart.getMonth() === addDays(weekEnd, -1).getMonth()
      ? new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(weekStart)
      : `${fmtMonthDay(weekStart)} – ${fmtMonthDay(addDays(weekEnd, -1))}, ${weekEnd.getFullYear()}`;

  const dueOn = (d: Date) => (assignments.data ?? []).filter((a) => a.dueAt && isSameDay(new Date(a.dueAt), d));

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-2 px-4 pt-6 pb-4 md:px-8">
        <h1 className="mr-auto text-xl font-semibold tracking-tight md:text-2xl">{label}</h1>
        <div className="flex items-center gap-1">
          <Button size="icon" variant="ghost" aria-label="Previous week" onClick={() => setAnchor(addDays(anchor, -7))}>
            <ChevronLeft className="size-4" />
          </Button>
          <Button size="sm" onClick={() => setAnchor(new Date())}>
            Today
          </Button>
          <Button size="icon" variant="ghost" aria-label="Next week" onClick={() => setAnchor(addDays(anchor, 7))}>
            <ChevronRight className="size-4" />
          </Button>
        </div>
        <Button variant="primary" size="sm" onClick={() => composer.event()}>
          <Plus className="size-3.5" />
          Event
        </Button>
      </header>
      {wide ? (
        <WeekGrid days={days} events={events.data ?? []} dueOn={dueOn} classById={classById} />
      ) : (
        <Agenda days={days} events={events.data ?? []} dueOn={dueOn} classById={classById} />
      )}
    </div>
  );
}

interface ViewProps {
  days: Date[];
  events: CalendarEventDTO[];
  dueOn: (d: Date) => AssignmentDTO[];
  classById: Map<string, ClassDTO>;
}

function WeekGrid({ days, events, dueOn, classById }: ViewProps) {
  const composer = useComposer();
  const scroller = useRef<HTMLDivElement>(null);
  const now = useNow();
  useEffect(() => {
    scroller.current?.scrollTo({ top: HOUR_PX * 7.5 });
  }, []);

  const timed = events.filter((e) => !e.allDay).map((e) => ({ ...e, id: e.id, start: new Date(e.startsAt), end: new Date(e.endsAt) }));
  const allDay = (d: Date) => events.filter((e) => e.allDay && isSameDay(new Date(e.startsAt), d));
  const color = (e: { classId: string | null }) => (e.classId ? classById.get(e.classId)?.color : undefined) ?? "var(--accent)";

  return (
    <div className="mx-4 mb-4 flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-soft md:mx-8 md:mb-6">
      {/* Day headers + all-day lane */}
      <div className="grid grid-cols-[56px_repeat(7,1fr)] border-b border-border">
        <div />
        {days.map((d) => {
          const today = isSameDay(d, now);
          return (
            <div key={d.toISOString()} className="min-w-0 border-l border-border px-2 pt-2 pb-1.5">
              <div className="flex items-baseline gap-1.5">
                <span className="text-[11px] font-medium tracking-wide text-fg-subtle uppercase">{fmtWeekday(d)}</span>
                <span className={cn("grid size-6 place-items-center rounded-full text-[13px] font-semibold", today ? "bg-accent text-accent-fg" : "text-fg")}>{d.getDate()}</span>
              </div>
              <div className="mt-1 flex min-h-5 flex-col gap-0.5">
                {allDay(d).map((e) => (
                  <button key={e.id} onClick={() => composer.event(e)} className="truncate rounded px-1.5 py-0.5 text-left text-[11px] font-medium text-white" style={{ background: color(e) }}>
                    {e.title}
                  </button>
                ))}
                {dueOn(d).map((a) => (
                  <button
                    key={a.id}
                    onClick={() => composer.assignment(a)}
                    className={cn("truncate rounded border px-1.5 py-0.5 text-left text-[11px]", a.status === "done" ? "text-fg-subtle line-through" : "text-fg")}
                    style={{ borderColor: color(a) }}
                    title={`Due: ${a.title}`}
                  >
                    {a.title}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {/* Time grid */}
      <div ref={scroller} className="relative min-h-0 flex-1 overflow-y-auto">
        <div className="grid grid-cols-[56px_repeat(7,1fr)]" style={{ height: HOUR_PX * 24 }}>
          <div className="relative">
            {Array.from({ length: 23 }, (_, h) => (
              <span key={h} className="absolute right-2 -translate-y-1/2 text-[10px] text-fg-subtle tabular-nums" style={{ top: (h + 1) * HOUR_PX }}>
                {fmtTime(atMinutes(days[0]!, (h + 1) * 60)).replace(":00", "")}
              </span>
            ))}
          </div>
          {days.map((d) => (
            <div
              key={d.toISOString()}
              className="relative border-l border-border"
              style={{ backgroundImage: `repeating-linear-gradient(to bottom, transparent 0 ${HOUR_PX - 1}px, var(--border) ${HOUR_PX - 1}px ${HOUR_PX}px)` }}
              onDoubleClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const minutes = snapMinutes(((e.clientY - rect.top) / HOUR_PX) * 60, 30);
                const start = atMinutes(d, minutes);
                composer.event({ startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 3_600_000).toISOString() });
              }}
            >
              {layoutDay(timed, d).map(({ item, top, height, column, columns }) => (
                <button
                  key={item.id}
                  onClick={() => composer.event(item)}
                  className="absolute overflow-hidden rounded-md px-1.5 py-1 text-left text-[11px] leading-tight transition-[filter] hover:brightness-95"
                  style={{
                    top: (top / 60) * HOUR_PX + 1,
                    height: (height / 60) * HOUR_PX - 2,
                    left: `calc(${(column / columns) * 100}% + 2px)`,
                    width: `calc(${100 / columns}% - 4px)`,
                    background: `color-mix(in oklch, ${color(item)} 18%, var(--surface))`,
                    borderLeft: `3px solid ${color(item)}`,
                  }}
                >
                  <span className="block truncate font-medium text-fg">{item.title}</span>
                  {height >= 40 && <span className="block truncate text-fg-muted">{fmtTime(item.start)}</span>}
                </button>
              ))}
              {isSameDay(d, now) && (
                <div className="pointer-events-none absolute inset-x-0 z-10 h-px bg-now" style={{ top: ((now.getHours() * 60 + now.getMinutes()) / 60) * HOUR_PX }}>
                  <span className="absolute -top-1 -left-1 size-2 rounded-full bg-now" />
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Phone layout: a readable day-by-day list rather than a squeezed 7-column grid. */
function Agenda({ days, events, dueOn, classById }: ViewProps) {
  const composer = useComposer();
  const now = new Date();
  return (
    <div className="flex flex-col gap-3 px-4 pb-6">
      {days.map((d) => {
        const dayEvents = events.filter((e) => isSameDay(new Date(e.startsAt), d) || (new Date(e.startsAt) < d && new Date(e.endsAt) > d));
        const due = dueOn(d);
        const today = isSameDay(d, now);
        return (
          <Card key={d.toISOString()} className={cn("p-3", today && "ring-1 ring-accent/40")}>
            <div className="mb-1 flex items-baseline gap-2">
              <span className={cn("text-sm font-semibold", today && "text-accent")}>{today ? "Today" : fmtWeekday(d)}</span>
              <span className="text-xs text-fg-muted">{fmtMonthDay(d)}</span>
            </div>
            {!dayEvents.length && !due.length && <p className="py-1 text-[13px] text-fg-subtle">Nothing planned</p>}
            {dayEvents.map((e) => (
              <button key={e.id} onClick={() => composer.event(e)} className="flex w-full items-center gap-3 rounded-lg py-2 text-left">
                <span className="w-16 shrink-0 text-xs whitespace-nowrap text-fg-muted tabular-nums">{e.allDay ? "All day" : fmtTime(new Date(e.startsAt))}</span>
                <span className="h-8 w-1 rounded-full" style={{ background: (e.classId && classById.get(e.classId)?.color) || "var(--accent)" }} />
                <span className="min-w-0 flex-1 truncate text-sm">{e.title}</span>
              </button>
            ))}
            {due.map((a) => (
              <button key={a.id} onClick={() => composer.assignment(a)} className="flex w-full items-center gap-3 rounded-lg py-2 text-left">
                <span className="w-16 shrink-0 text-xs text-fg-muted">Due</span>
                <span className="size-2 rounded-full" style={{ background: (a.classId && classById.get(a.classId)?.color) || "var(--fg-subtle)" }} />
                <span className={cn("min-w-0 flex-1 truncate text-sm", a.status === "done" && "text-fg-subtle line-through")}>{a.title}</span>
              </button>
            ))}
          </Card>
        );
      })}
    </div>
  );
}

function useNow(intervalMs = 60_000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}
