import { useState } from "react";
import { ListTodo, Plus } from "lucide-react";
import { DUE_BUCKET_LABELS, dueBucket, type DueBucket } from "@pc/calendar-core";
import type { AssignmentDTO, ClassDTO } from "@pc/shared-types";
import { Button, Card, EmptyState, Input, Select, Spinner } from "@pc/ui";
import { AssignmentRow } from "../components/AssignmentRow.tsx";
import { useComposer } from "../components/editors.tsx";
import { useAssignments, useClasses, useCreate } from "../data/queries.ts";

const ORDER: DueBucket[] = ["overdue", "today", "tomorrow", "this_week", "later", "no_date"];

export function Tasks({ classId: fixedClass }: { classId?: string } = {}) {
  const assignments = useAssignments();
  const classes = useClasses();
  const composer = useComposer();
  const [filter, setFilter] = useState<string>(fixedClass ?? "");
  const [showDone, setShowDone] = useState(false);
  const classById = new Map(classes.data?.map((c) => [c.id, c]));
  const now = new Date();

  const visible = (assignments.data ?? []).filter((a) => !filter || a.classId === filter);
  const open = visible.filter((a) => a.status !== "done");
  const done = visible.filter((a) => a.status === "done").sort((x, y) => (y.completedAt ?? "").localeCompare(x.completedAt ?? ""));
  const groups = new Map<DueBucket, AssignmentDTO[]>();
  for (const a of open) {
    const b = dueBucket(a.dueAt ? new Date(a.dueAt) : null, now);
    groups.set(b, [...(groups.get(b) ?? []), a]);
  }

  return (
    <div className={fixedClass ? "" : "mx-auto max-w-3xl px-4 py-6 md:px-8 md:py-10"}>
      {!fixedClass && (
        <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Tasks</h1>
            <p className="mt-1 text-sm text-fg-muted">{open.length} open</p>
          </div>
          <div className="flex items-center gap-2">
            <Select aria-label="Filter by class" value={filter} onChange={(e) => setFilter(e.target.value)} className="w-44">
              <option value="">All classes</option>
              {classes.data?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
            <Button variant="primary" onClick={() => composer.assignment({ classId: filter || null })}>
              <Plus className="size-4" />
              New
            </Button>
          </div>
        </header>
      )}

      <QuickAdd classId={filter || null} classes={classes.data ?? []} />

      {assignments.isPending ? (
        <div className="grid place-items-center py-16 text-fg-subtle">
          <Spinner />
        </div>
      ) : open.length === 0 && done.length === 0 ? (
        <Card>
          <EmptyState icon={<ListTodo className="size-6" />} title="No tasks yet" description="Add assignments, exams, and projects. Everything stays in sync across your devices." />
        </Card>
      ) : (
        <div className="flex flex-col gap-4">
          {ORDER.filter((b) => groups.has(b)).map((b) => (
            <Card key={b} className="p-2">
              <p className={`px-3 pt-2 pb-1 text-[11px] font-semibold tracking-wide uppercase ${b === "overdue" ? "text-danger" : "text-fg-subtle"}`}>
                {DUE_BUCKET_LABELS[b]} · {groups.get(b)!.length}
              </p>
              {groups.get(b)!.map((a) => (
                <AssignmentRow key={a.id} a={a} klass={a.classId ? classById.get(a.classId) : undefined} showClass={!fixedClass} />
              ))}
            </Card>
          ))}
          {done.length > 0 && (
            <div>
              <button className="px-3 py-1 text-[13px] font-medium text-fg-muted hover:text-fg" onClick={() => setShowDone(!showDone)}>
                {showDone ? "Hide" : "Show"} completed ({done.length})
              </button>
              {showDone && (
                <Card className="mt-2 p-2 animate-fade-in">
                  {done.map((a) => (
                    <AssignmentRow key={a.id} a={a} klass={a.classId ? classById.get(a.classId) : undefined} showClass={!fixedClass} />
                  ))}
                </Card>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Type-and-enter capture; defaults to due tomorrow at 11:59 PM. */
function QuickAdd({ classId, classes }: { classId: string | null; classes: ClassDTO[] }) {
  const create = useCreate("assignments");
  const [title, setTitle] = useState("");
  const klass = classes.find((c) => c.id === classId);
  return (
    <form
      className="mb-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!title.trim()) return;
        const due = new Date();
        due.setDate(due.getDate() + 1);
        due.setHours(23, 59, 0, 0);
        create.mutate({ title: title.trim(), classId, dueAt: due.toISOString() });
        setTitle("");
      }}
    >
      <Input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder={`Add a task${klass ? ` to ${klass.name}` : ""}, due tomorrow. Press Enter.`}
        className="h-11 rounded-xl px-4"
        aria-label="Quick add task"
      />
    </form>
  );
}
