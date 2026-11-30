import { useEffect, useState } from "react";
import { Flag } from "lucide-react";
import type { AssignmentDTO, ClassDTO } from "@pc/shared-types";
import { Badge, CheckCircle, cn } from "@pc/ui";
import { fmtDue } from "../lib/format.ts";
import { useUpdate } from "../data/queries.ts";
import { useComposer } from "./editors.tsx";

export function AssignmentRow({ a, klass, showClass = true }: { a: AssignmentDTO; klass?: ClassDTO; showClass?: boolean }) {
  const update = useUpdate("assignments");
  const composer = useComposer();
  const done = a.status === "done";
  const overdue = !done && a.dueAt && new Date(a.dueAt) < new Date();
  // Let the check animation land before the row moves to its new group.
  const [pending, setPending] = useState<boolean | null>(null);
  useEffect(() => {
    if (pending === null) return;
    const t = setTimeout(() => {
      update.mutate({ item: a, patch: { status: pending ? "done" : "todo" } });
      setPending(null);
    }, 280);
    return () => clearTimeout(t);
  }, [pending]); // eslint-disable-line react-hooks/exhaustive-deps

  const checked = pending ?? done;
  return (
    <div className="group flex items-start gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-surface-2">
      <div className="pt-0.5">
        <CheckCircle checked={checked} onChange={setPending} color={klass?.color} label={`Mark ${a.title} ${done ? "not done" : "done"}`} />
      </div>
      <button className="min-w-0 flex-1 text-left" onClick={() => composer.assignment(a)}>
        <div className={cn("truncate text-sm transition-colors", checked ? "text-fg-subtle line-through" : "text-fg")}>{a.title}</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
          {showClass && klass && (
            <span className="inline-flex items-center gap-1.5">
              <span className="size-1.5 rounded-full" style={{ background: klass.color }} />
              {klass.name}
            </span>
          )}
          {a.dueAt && <span className={cn(overdue && "font-medium text-danger")}>{fmtDue(a.dueAt)}</span>}
          {a.kind !== "assignment" && <Badge>{a.kind}</Badge>}
          {!done && a.dueCertainty === "tentative" && <Badge tone="warning">date not confirmed</Badge>}
          {!done && !a.dueAt && a.dueCertainty === "unknown" && a.source !== "manual" && <Badge>no date yet</Badge>}
        </div>
      </button>
      {a.priority === "high" && !done && <Flag className="mt-1 size-3.5 shrink-0 text-warning" aria-label="High priority" />}
    </div>
  );
}
