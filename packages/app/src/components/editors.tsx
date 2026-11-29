import { createContext, useCallback, useContext, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { addDays, startOfDay } from "@pc/calendar-core";
import {
  ASSIGNMENT_KINDS,
  EVENT_CATEGORIES,
  PRIORITIES,
  type AssignmentDTO,
  type CalendarEventDTO,
  type ClassDTO,
} from "@pc/shared-types";
import { Button, CLASS_COLORS, Dialog, Field, Input, Select, Textarea, cn } from "@pc/ui";
import { fromLocalInput, toLocalInput } from "../lib/format.ts";
import { useClasses, useCreate, useRemove, useUpdate } from "../data/queries.ts";

type Draft<T> = Partial<T> & { id?: string };
type Open =
  | { kind: "assignment"; value: Draft<AssignmentDTO> }
  | { kind: "event"; value: Draft<CalendarEventDTO> }
  | { kind: "class"; value: Draft<ClassDTO> }
  | null;

interface Composer {
  assignment: (v?: Draft<AssignmentDTO>) => void;
  event: (v?: Draft<CalendarEventDTO>) => void;
  klass: (v?: Draft<ClassDTO>) => void;
}
const Ctx = createContext<Composer | null>(null);
export const useComposer = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error("ComposerProvider missing");
  return c;
};

export function ComposerProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<Open>(null);
  const close = useCallback(() => setOpen(null), []);
  const composer = useMemo<Composer>(
    () => ({
      assignment: (value = {}) => setOpen({ kind: "assignment", value }),
      event: (value = {}) => setOpen({ kind: "event", value }),
      klass: (value = {}) => setOpen({ kind: "class", value }),
    }),
    [],
  );
  return (
    <Ctx.Provider value={composer}>
      {children}
      {open?.kind === "assignment" && <AssignmentEditor initial={open.value} onClose={close} />}
      {open?.kind === "event" && <EventEditor initial={open.value} onClose={close} />}
      {open?.kind === "class" && <ClassEditor initial={open.value} onClose={close} />}
    </Ctx.Provider>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace("_", " ");

function ClassSelect({ value, onChange, id }: { value: string | null | undefined; onChange: (v: string | null) => void; id: string }) {
  const classes = useClasses();
  return (
    <Select id={id} value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">No class</option>
      {classes.data
        ?.filter((c) => !c.archived)
        .map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
    </Select>
  );
}

function Footer({ onDelete, onClose, saving, isNew }: { onDelete?: () => void; onClose: () => void; saving: boolean; isNew: boolean }) {
  return (
    <div className="flex w-full items-center gap-2">
      {!isNew && onDelete && (
        <Button variant="danger" size="md" onClick={onDelete}>
          Delete
        </Button>
      )}
      <div className="flex-1" />
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" type="submit" form="editor" loading={saving}>
        {isNew ? "Create" : "Save"}
      </Button>
    </div>
  );
}

/** Only the fields the user actually changed are sent, so concurrent edits to other fields never collide. */
function diff<T extends Record<string, unknown>>(original: Partial<T>, next: T): Partial<T> {
  const out: Partial<T> = {};
  for (const k of Object.keys(next) as (keyof T)[]) if (next[k] !== original[k]) out[k] = next[k];
  return out;
}

function AssignmentEditor({ initial, onClose }: { initial: Draft<AssignmentDTO>; onClose: () => void }) {
  const isNew = !initial.id;
  const create = useCreate("assignments");
  const update = useUpdate("assignments");
  const remove = useRemove("assignments");
  const [v, setV] = useState({
    title: initial.title ?? "",
    classId: initial.classId ?? null,
    kind: initial.kind ?? "assignment",
    priority: initial.priority ?? "normal",
    dueAt: initial.dueAt === undefined && isNew ? defaultDue() : (initial.dueAt ?? null),
    description: initial.description ?? "",
  });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const values = { ...v, description: v.description || null };
    if (isNew) await create.mutateAsync(values);
    else {
      const patch = diff(initial as Record<string, unknown>, values);
      if (Object.keys(patch).length) update.mutate({ item: initial as AssignmentDTO, patch });
    }
    onClose();
  };

  return (
    <Dialog open onClose={onClose} title={isNew ? "New assignment" : "Edit assignment"} footer={<Footer isNew={isNew} saving={create.isPending} onClose={onClose} onDelete={() => (remove.mutate(initial as AssignmentDTO), onClose())} />}>
      <form id="editor" onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Title">
          {(id) => <Input id={id} data-autofocus value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} placeholder="Chemistry worksheet" required maxLength={200} />}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Class">{(id) => <ClassSelect id={id} value={v.classId} onChange={(classId) => setV({ ...v, classId })} />}</Field>
          <Field label="Type">
            {(id) => (
              <Select id={id} value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value as typeof v.kind })}>
                {ASSIGNMENT_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {cap(k)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Due">
            {(id) => <Input id={id} type="datetime-local" value={toLocalInput(v.dueAt)} onChange={(e) => setV({ ...v, dueAt: fromLocalInput(e.target.value) })} />}
          </Field>
          <Field label="Priority">
            {(id) => (
              <Select id={id} value={v.priority} onChange={(e) => setV({ ...v, priority: e.target.value as typeof v.priority })}>
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {cap(p)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <Field label="Notes">{(id) => <Textarea id={id} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}</Field>
      </form>
    </Dialog>
  );
}

function defaultDue() {
  const d = addDays(startOfDay(new Date()), 1);
  d.setHours(23, 59);
  return d.toISOString();
}

function EventEditor({ initial, onClose }: { initial: Draft<CalendarEventDTO>; onClose: () => void }) {
  const isNew = !initial.id;
  const create = useCreate("events");
  const update = useUpdate("events");
  const remove = useRemove("events");
  const start = initial.startsAt ?? nextHalfHour().toISOString();
  const [v, setV] = useState({
    title: initial.title ?? "",
    classId: initial.classId ?? null,
    category: initial.category ?? "other",
    startsAt: start,
    endsAt: initial.endsAt ?? new Date(new Date(start).getTime() + 3_600_000).toISOString(),
    location: initial.location ?? "",
    description: initial.description ?? "",
  });
  const invalid = new Date(v.endsAt) <= new Date(v.startsAt);

  const setStart = (iso: string | null) => {
    if (!iso) return;
    const duration = new Date(v.endsAt).getTime() - new Date(v.startsAt).getTime();
    setV({ ...v, startsAt: iso, endsAt: new Date(new Date(iso).getTime() + Math.max(duration, 900_000)).toISOString() });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (invalid) return;
    const values = { ...v, location: v.location || null, description: v.description || null };
    if (isNew) await create.mutateAsync(values);
    else {
      const patch = diff(initial as Record<string, unknown>, values);
      if (Object.keys(patch).length) update.mutate({ item: initial as CalendarEventDTO, patch });
    }
    onClose();
  };

  return (
    <Dialog open onClose={onClose} title={isNew ? "New event" : "Edit event"} footer={<Footer isNew={isNew} saving={create.isPending} onClose={onClose} onDelete={() => (remove.mutate(initial as CalendarEventDTO), onClose())} />}>
      <form id="editor" onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Title">
          {(id) => <Input id={id} data-autofocus value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} placeholder="Study session" required maxLength={200} />}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Starts">{(id) => <Input id={id} type="datetime-local" value={toLocalInput(v.startsAt)} onChange={(e) => setStart(fromLocalInput(e.target.value))} required />}</Field>
          <Field label="Ends" error={invalid ? "Must be after the start" : undefined}>
            {(id) => <Input id={id} type="datetime-local" value={toLocalInput(v.endsAt)} onChange={(e) => setV({ ...v, endsAt: fromLocalInput(e.target.value) ?? v.endsAt })} required />}
          </Field>
          <Field label="Class">{(id) => <ClassSelect id={id} value={v.classId} onChange={(classId) => setV({ ...v, classId })} />}</Field>
          <Field label="Category">
            {(id) => (
              <Select id={id} value={v.category} onChange={(e) => setV({ ...v, category: e.target.value as typeof v.category })}>
                {EVENT_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {cap(c)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <Field label="Location">{(id) => <Input id={id} value={v.location} onChange={(e) => setV({ ...v, location: e.target.value })} />}</Field>
        <Field label="Notes">{(id) => <Textarea id={id} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}</Field>
      </form>
    </Dialog>
  );
}

function nextHalfHour() {
  const d = new Date();
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() < 30 ? 30 : 60);
  return d;
}

function ClassEditor({ initial, onClose }: { initial: Draft<ClassDTO>; onClose: () => void }) {
  const isNew = !initial.id;
  const create = useCreate("classes");
  const update = useUpdate("classes");
  const remove = useRemove("classes");
  const [v, setV] = useState({
    name: initial.name ?? "",
    code: initial.code ?? "",
    instructor: initial.instructor ?? "",
    location: initial.location ?? "",
    color: initial.color ?? CLASS_COLORS[0],
  });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const values = { ...v, code: v.code || null, instructor: v.instructor || null, location: v.location || null };
    if (isNew) await create.mutateAsync(values);
    else {
      const patch = diff(initial as Record<string, unknown>, values);
      if (Object.keys(patch).length) update.mutate({ item: initial as ClassDTO, patch });
    }
    onClose();
  };

  return (
    <Dialog open onClose={onClose} title={isNew ? "New class" : "Edit class"} footer={<Footer isNew={isNew} saving={create.isPending} onClose={onClose} onDelete={() => (remove.mutate(initial as ClassDTO), onClose())} />}>
      <form id="editor" onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Name">{(id) => <Input id={id} data-autofocus value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="AP Chemistry" required maxLength={120} />}</Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Code">{(id) => <Input id={id} value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} placeholder="CHEM 110" />}</Field>
          <Field label="Room">{(id) => <Input id={id} value={v.location} onChange={(e) => setV({ ...v, location: e.target.value })} />}</Field>
        </div>
        <Field label="Instructor">{(id) => <Input id={id} value={v.instructor} onChange={(e) => setV({ ...v, instructor: e.target.value })} />}</Field>
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium text-fg-muted">Color</span>
          <div className="flex gap-2">
            {CLASS_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={`Color ${c}`}
                aria-pressed={v.color === c}
                onClick={() => setV({ ...v, color: c })}
                className={cn("size-7 rounded-full transition-transform hover:scale-110", v.color === c && "ring-2 ring-fg ring-offset-2 ring-offset-surface")}
                style={{ background: c }}
              />
            ))}
          </div>
        </div>
      </form>
    </Dialog>
  );
}
