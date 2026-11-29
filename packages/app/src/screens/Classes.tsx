import { GraduationCap, MapPin, Pencil, Plus, User } from "lucide-react";
import { Link, useParams } from "wouter";
import { Button, Card, EmptyState, Spinner } from "@pc/ui";
import { useComposer } from "../components/editors.tsx";
import { useAssignments, useClasses } from "../data/queries.ts";
import { Tasks } from "./Tasks.tsx";

export function Classes() {
  const classes = useClasses();
  const assignments = useAssignments();
  const composer = useComposer();
  const openCount = (id: string) => assignments.data?.filter((a) => a.classId === id && a.status !== "done").length ?? 0;

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 md:px-8 md:py-10">
      <header className="mb-6 flex items-end justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Classes</h1>
          <p className="mt-1 text-sm text-fg-muted">{classes.data?.length ?? 0} this term</p>
        </div>
        <Button variant="primary" onClick={() => composer.klass()}>
          <Plus className="size-4" />
          New class
        </Button>
      </header>
      {classes.isPending ? (
        <div className="grid place-items-center py-16 text-fg-subtle">
          <Spinner />
        </div>
      ) : !classes.data?.length ? (
        <Card>
          <EmptyState
            icon={<GraduationCap className="size-6" />}
            title="Add your first class"
            description="Classes group your assignments, exams, and schedule, with a color for each."
            action={<Button variant="primary" onClick={() => composer.klass()}>New class</Button>}
          />
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {classes.data.map((c) => (
            <Link key={c.id} href={`/classes/${c.id}`} className="group">
              <Card className="relative overflow-hidden p-5 transition-all duration-200 group-hover:-translate-y-0.5 group-hover:shadow-float">
                <div className="absolute inset-x-0 top-0 h-1" style={{ background: c.color }} />
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate font-semibold tracking-tight">{c.name}</h3>
                    {c.code && <p className="text-xs text-fg-muted">{c.code}</p>}
                  </div>
                  <span className="rounded-full px-2 py-0.5 text-xs font-medium" style={{ background: `color-mix(in oklch, ${c.color} 16%, transparent)`, color: c.color }}>
                    {openCount(c.id)} open
                  </span>
                </div>
                <div className="mt-4 flex flex-col gap-1 text-[13px] text-fg-muted">
                  {c.instructor && (
                    <span className="flex items-center gap-1.5">
                      <User className="size-3.5" />
                      {c.instructor}
                    </span>
                  )}
                  {c.location && (
                    <span className="flex items-center gap-1.5">
                      <MapPin className="size-3.5" />
                      {c.location}
                    </span>
                  )}
                </div>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export function ClassDetail() {
  const { id } = useParams<{ id: string }>();
  const classes = useClasses();
  const composer = useComposer();
  const c = classes.data?.find((x) => x.id === id);
  if (classes.isPending) return null;
  if (!c) {
    return <EmptyState title="Class not found" description="It may have been deleted on another device." action={<Link href="/classes" className="text-accent">Back to classes</Link>} />;
  }
  return (
    <div className="mx-auto max-w-3xl px-4 py-6 md:px-8 md:py-10">
      <Link href="/classes" className="text-[13px] text-fg-muted hover:text-fg">
        ← Classes
      </Link>
      <header className="mt-3 mb-6 flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="size-10 rounded-xl" style={{ background: c.color }} />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{c.name}</h1>
            <p className="text-sm text-fg-muted">{[c.code, c.instructor, c.location].filter(Boolean).join(" · ") || "No details yet"}</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button size="icon" variant="ghost" aria-label="Edit class" onClick={() => composer.klass(c)}>
            <Pencil className="size-4" />
          </Button>
          <Button variant="primary" onClick={() => composer.assignment({ classId: c.id })}>
            <Plus className="size-4" />
            Assignment
          </Button>
        </div>
      </header>
      <Tasks classId={c.id} />
    </div>
  );
}
