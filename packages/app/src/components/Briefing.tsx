import { useState } from "react";
import { CalendarPlus, RefreshCw, Sparkles } from "lucide-react";
import type { StudySessionProposal } from "@pc/shared-types";
import { Badge, Button, Card, SegmentedControl, Spinner, cn } from "@pc/ui";
import { useApi } from "../data/api.tsx";
import { useAiMutation, useAiStatus, useBriefing, usePriorities } from "../data/ai.ts";
import { useClasses, useCreate } from "../data/queries.ts";
import { fmtDue, fmtTime, fmtWeekday, fmtMonthDay } from "../lib/format.ts";

/** Daily/weekly briefing built from your actual records, with an optional Claude summary. */
export function BriefingCard() {
  const api = useApi();
  const status = useAiStatus();
  const [kind, setKind] = useState<"daily" | "weekly">("daily");
  const briefing = useBriefing(kind);
  const generate = useAiMutation((k: "daily" | "weekly") => api.ai.briefings.generate(k));
  const b = briefing.data;
  const c = b?.content;
  const stale = b && Date.now() - new Date(b.updatedAt).getTime() > 3 * 3_600_000;

  return (
    <Card className="p-5">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Sparkles className="size-4 text-accent" />
        <h2 className="flex-1 text-[15px] font-semibold tracking-tight">Briefing</h2>
        <SegmentedControl
          ariaLabel="Briefing period"
          value={kind}
          onChange={setKind}
          options={[
            { value: "daily", label: "Today" },
            { value: "weekly", label: "This week" },
          ]}
        />
        <Button size="sm" variant="ghost" onClick={() => generate.mutate(kind)} loading={generate.isPending} aria-label="Refresh briefing">
          {!generate.isPending && <RefreshCw className="size-3.5" />}
          {b ? "Refresh" : "Generate"}
        </Button>
      </div>
      {briefing.isPending && <Spinner />}
      {!briefing.isPending && !b && (
        <p className="text-[13px] text-fg-muted">
          No {kind} briefing yet. Generate one now, or it'll be ready automatically at the time set in Settings.
          {status.data && !status.data.claude && " (Without Claude configured you'll get the facts without a written summary.)"}
        </p>
      )}
      {b && c && (
        <div className="flex flex-col gap-3">
          {b.narrative ? <p className="text-sm whitespace-pre-wrap">{b.narrative}</p> : null}
          <div className="grid gap-3 text-[13px] sm:grid-cols-2">
            <Fact title={kind === "daily" ? "Due today" : "Coming up"} empty="Nothing due">
              {(kind === "daily" ? c.dueToday : [...c.dueToday, ...c.dueSoon]).slice(0, 6).map((a) => (
                <li key={a.id}>
                  {a.title} <span className="text-fg-subtle">· {fmtDue(a.dueAt)}</span>
                </li>
              ))}
            </Fact>
            <Fact title="Tests" empty="No tests coming up">
              {c.exams.slice(0, 5).map((a) => (
                <li key={a.id}>
                  {a.title} <span className="text-fg-subtle">· {fmtDue(a.dueAt)}</span>
                </li>
              ))}
            </Fact>
            {!!c.emails.length && (
              <Fact title="New school email" empty="">
                {c.emails.slice(0, 4).map((e) => (
                  <li key={e.id}>{e.summary ?? e.subject}</li>
                ))}
              </Fact>
            )}
            {!!c.classUpdates.length && (
              <Fact title="Recent class updates" empty="">
                {c.classUpdates.slice(0, 4).map((u) => (
                  <li key={u.id}>{u.summary}</li>
                ))}
              </Fact>
            )}
          </div>
          {(c.overloadedDays.length > 0 || c.conflicts.length > 0 || c.tentative.length > 0) && (
            <div className="flex flex-wrap gap-1.5">
              {c.overloadedDays.map((d) => (
                <Badge key={d.date} tone="warning">
                  {d.count} things due {fmtWeekday(new Date(`${d.date}T12:00:00`))}
                </Badge>
              ))}
              {c.conflicts.map((x) => (
                <Badge key={`${x.a}${x.b}`} tone="danger">
                  Overlap: {x.a} / {x.b}
                </Badge>
              ))}
              {c.tentative.length > 0 && <Badge tone="warning">{c.tentative.length} unconfirmed date{c.tentative.length > 1 ? "s" : ""}</Badge>}
            </div>
          )}
          <p className={cn("text-xs text-fg-subtle", stale && "text-warning")}>
            Updated {new Date(b.updatedAt).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })}
            {stale ? " · refresh for the latest" : ""}
          </p>
        </div>
      )}
    </Card>
  );
}

function Fact({ title, empty, children }: { title: string; empty: string; children: React.ReactNode[] }) {
  return (
    <div>
      <p className="mb-1 text-xs font-semibold tracking-wide text-fg-subtle uppercase">{title}</p>
      {children.length ? <ul className="flex flex-col gap-0.5">{children}</ul> : <p className="text-fg-muted">{empty}</p>}
    </div>
  );
}

/** Ranked open work plus proposed study sessions; proposals are only added when you click. */
export function PrioritiesCard() {
  const p = usePriorities();
  const classes = useClasses();
  const create = useCreate("events");
  const [added, setAdded] = useState<Set<string>>(new Set());
  const items = p.data?.items.filter((i) => i.bucket !== "later").slice(0, 5) ?? [];
  const plan = p.data?.studyPlan ?? [];
  if (p.isPending || (!items.length && !plan.length)) return null;
  const add = (s: StudySessionProposal) =>
    create.mutate({ title: s.title, startsAt: s.startsAt, endsAt: s.endsAt, category: "study", classId: s.classId, description: s.reason, allDay: false }, { onSuccess: () => setAdded((a) => new Set(a).add(s.startsAt)) });

  return (
    <Card className="p-5">
      <h2 className="mb-3 text-[15px] font-semibold tracking-tight">Priorities</h2>
      <ol className="flex flex-col gap-2">
        {items.map((i) => (
          <li key={i.assignmentId} className="flex items-start gap-2 text-sm">
            <Badge tone={i.bucket === "urgent" ? "danger" : i.bucket === "soon" ? "warning" : "accent"}>{i.bucket === "prepare" ? "prepare" : i.bucket}</Badge>
            <div className="min-w-0">
              <p className="truncate">{i.title}</p>
              <p className="text-xs text-fg-muted">
                {[classes.data?.find((c) => c.id === i.classId)?.name, fmtDue(i.dueAt), ...i.reasons].filter(Boolean).join(" · ")}
              </p>
            </div>
          </li>
        ))}
      </ol>
      {plan.length > 0 && (
        <>
          <p className="mt-4 mb-2 text-xs font-semibold tracking-wide text-fg-subtle uppercase">Suggested study time</p>
          <ul className="flex flex-col gap-1.5">
            {plan.map((s) => (
              <li key={s.startsAt} className="flex items-center gap-2 text-[13px]">
                <span className="min-w-0 flex-1 truncate">
                  {fmtWeekday(new Date(s.startsAt))} {fmtMonthDay(new Date(s.startsAt))}, {fmtTime(new Date(s.startsAt))} · {s.title.replace(/^Study: /, "")}
                </span>
                <Button size="sm" variant={added.has(s.startsAt) ? "ghost" : "secondary"} disabled={added.has(s.startsAt)} onClick={() => add(s)}>
                  <CalendarPlus className="size-3.5" />
                  {added.has(s.startsAt) ? "Added" : "Add"}
                </Button>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-fg-subtle">Placed in free time before your tests. Nothing is added unless you click.</p>
        </>
      )}
    </Card>
  );
}
