import { useMemo } from "react";
import { CalendarDays, CheckCircle2, NotebookPen, Plus, Settings as SettingsIcon } from "lucide-react";
import { Link } from "wouter";
import { addDays, dueBucket, startOfDay } from "@pc/calendar-core";
import { Button, Card, EmptyState } from "@pc/ui";
import { useSession } from "../auth.tsx";
import { AssignmentRow } from "../components/AssignmentRow.tsx";
import { BriefingCard, PrioritiesCard } from "../components/Briefing.tsx";
import { useClassCapture } from "../components/Capture.tsx";
import { useComposer } from "../components/editors.tsx";
import { useAssignments, useClasses, useEventRange } from "../data/queries.ts";
import { fmtFullDate, fmtTime, greeting } from "../lib/format.ts";

export function Today() {
  const { user } = useSession();
  const composer = useComposer();
  const capture = useClassCapture();
  const now = new Date();
  const dayStart = useMemo(() => startOfDay(new Date()), []);
  const dayEnd = useMemo(() => addDays(dayStart, 1), [dayStart]);
  const events = useEventRange(dayStart, dayEnd);
  const assignments = useAssignments();
  const classes = useClasses();
  const classById = new Map(classes.data?.map((c) => [c.id, c]));

  const open = (assignments.data ?? []).filter((a) => a.status !== "done");
  const overdue = open.filter((a) => dueBucket(a.dueAt ? new Date(a.dueAt) : null, now) === "overdue");
  const soon = open
    .filter((a) => ["today", "tomorrow", "this_week"].includes(dueBucket(a.dueAt ? new Date(a.dueAt) : null, now)))
    .sort((x, y) => (x.dueAt ?? "").localeCompare(y.dueAt ?? ""));

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 md:px-8 md:py-10">
      <header className="relative mb-8">
        <div className="absolute top-0 right-0 flex gap-1">
          <Button size="sm" variant="secondary" onClick={() => capture.open()}>
            <NotebookPen className="size-3.5" />
            Capture
          </Button>
          <Link href="/settings" className="grid size-8 place-items-center rounded-lg text-fg-muted hover:bg-surface-3 md:hidden" aria-label="Settings">
            <SettingsIcon className="size-4" />
          </Link>
        </div>
        <p className="text-[13px] font-medium text-fg-muted">{fmtFullDate(now)}</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight md:text-[28px]">
          {greeting(now)}, {user.displayName.split(" ")[0]}
        </h1>
        <p className="mt-1 text-sm text-fg-muted">
          {events.data?.length ? `${events.data.length} event${events.data.length > 1 ? "s" : ""} today` : "Nothing scheduled today"}
          {" · "}
          {soon.length} due this week{overdue.length ? ` · ${overdue.length} overdue` : ""}
        </p>
      </header>

      <div className="mb-5 grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <BriefingCard />
        <PrioritiesCard />
      </div>

      <div className="grid gap-5 lg:grid-cols-[1fr_1.25fr]">
        <Card className="p-2">
          <SectionHeader title="Today's schedule" action={<Button size="sm" variant="ghost" onClick={() => composer.event()}><Plus className="size-3.5" />Event</Button>} />
          {events.data?.length ? (
            <ul className="flex flex-col">
              {events.data.map((e) => {
                const c = e.classId ? classById.get(e.classId) : undefined;
                const past = new Date(e.endsAt) < now;
                return (
                  <li key={e.id}>
                    <button onClick={() => composer.event(e)} className="flex w-full gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-surface-2">
                      <span className="w-1 self-stretch rounded-full" style={{ background: c?.color ?? "var(--accent)", opacity: past ? 0.4 : 1 }} />
                      <span className="min-w-0 flex-1">
                        <span className={`block truncate text-sm ${past ? "text-fg-subtle" : ""}`}>{e.title}</span>
                        <span className="text-xs text-fg-muted">
                          {e.allDay ? "All day" : `${fmtTime(new Date(e.startsAt))} – ${fmtTime(new Date(e.endsAt))}`}
                          {e.location ? ` · ${e.location}` : ""}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <EmptyState icon={<CalendarDays className="size-6" />} title="A clear day" description="No events on your calendar today." />
          )}
        </Card>

        <Card className="p-2">
          <SectionHeader title="Due soon" action={<Button size="sm" variant="ghost" onClick={() => composer.assignment()}><Plus className="size-3.5" />Assignment</Button>} />
          {overdue.length > 0 && (
            <>
              <p className="px-3 pt-1 pb-1 text-[11px] font-semibold tracking-wide text-danger uppercase">Overdue</p>
              {overdue.map((a) => (
                <AssignmentRow key={a.id} a={a} klass={a.classId ? classById.get(a.classId) : undefined} />
              ))}
            </>
          )}
          {soon.map((a) => (
            <AssignmentRow key={a.id} a={a} klass={a.classId ? classById.get(a.classId) : undefined} />
          ))}
          {!soon.length && !overdue.length && (
            <EmptyState icon={<CheckCircle2 className="size-6" />} title="You're all caught up" description="Nothing due in the next 7 days." />
          )}
        </Card>
      </div>
    </div>
  );
}

export function SectionHeader({ title, action }: { title: string; action?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between px-3 pt-2 pb-1">
      <h2 className="text-[13px] font-semibold text-fg">{title}</h2>
      {action}
    </div>
  );
}
