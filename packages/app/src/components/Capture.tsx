import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, ChevronDown, Info, Link2, Sparkles } from "lucide-react";
import type { CaptureItemDecision, Resolution } from "@pc/client";
import { EXTRACTED_TYPES, type CaptureDTO, type CaptureResult } from "@pc/shared-types";
import { Badge, Button, Dialog, Field, Input, Select, Spinner, Textarea, cn } from "@pc/ui";
import { useApi } from "../data/api.tsx";
import { errorText, useAiMutation, useAiStatus, useCapture } from "../data/ai.ts";
import { useClasses } from "../data/queries.ts";

type Item = CaptureResult["items"][number];
interface CaptureApi {
  open: (opts?: { classId?: string | null; captureId?: string }) => void;
}
const Ctx = createContext<CaptureApi | null>(null);
export const useClassCapture = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error("CaptureProvider missing");
  return c;
};

export function CaptureProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ classId: string | null; captureId: string | null } | null>(null);
  const api = useMemo<CaptureApi>(() => ({ open: (o = {}) => setState({ classId: o.classId ?? null, captureId: o.captureId ?? null }) }), []);
  const close = useCallback(() => setState(null), []);
  return (
    <Ctx.Provider value={api}>
      {children}
      {state && <CaptureDialog initialClassId={state.classId} initialCaptureId={state.captureId} onClose={close} />}
    </Ctx.Provider>
  );
}

function CaptureDialog({ initialClassId, initialCaptureId, onClose }: { initialClassId: string | null; initialCaptureId: string | null; onClose: () => void }) {
  const api = useApi();
  const status = useAiStatus();
  const classes = useClasses();
  const [text, setText] = useState("");
  const [classId, setClassId] = useState<string>(initialClassId ?? "");
  const [captureId, setCaptureId] = useState<string | null>(initialCaptureId);
  const capture = useCapture(captureId);
  const submit = useAiMutation((v: { text: string; classId: string | null }) => api.ai.captures.create(v.text, v.classId));
  const cap = capture.data;
  const unavailable = status.data && !status.data.claude;

  const title = cap ? (cap.status === "processing" ? "Reading your update…" : "Review what Claude understood") : "Class Capture";
  return (
    <Dialog open onClose={onClose} title={title} className="max-w-2xl" placement="top">
      {!captureId && (
        <form
          id="capture-form"
          onSubmit={(e) => {
            e.preventDefault();
            submit.mutate({ text, classId: classId || null }, { onSuccess: (c) => setCaptureId(c.id) });
          }}
          className="flex flex-col gap-3 pb-2"
        >
          <p className="text-[13px] text-fg-muted">Tell Claude what happened in class, in your own words. You'll see a preview before anything is saved.</p>
          <Textarea
            data-autofocus
            rows={5}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="We learned about ionic bonding today. The worksheet is due Wednesday and our unit test is next Monday."
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && text.trim().length >= 3) (e.currentTarget.form as HTMLFormElement).requestSubmit();
            }}
          />
          <Field label="Class">
            {(id) => (
            <Select id={id} value={classId} onChange={(e) => setClassId(e.target.value)}>
              <option value="">Let Claude figure it out</option>
              {classes.data?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
            )}
          </Field>
          {unavailable && <Notice tone="warning">Claude isn't set up on the server yet (ANTHROPIC_API_KEY). Capture will work once it is.</Notice>}
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={submit.isPending} disabled={text.trim().length < 3 || !!unavailable}>
              <Sparkles className="size-4" />
              Understand
            </Button>
          </div>
        </form>
      )}
      {captureId && !cap && <Loading label="Loading…" />}
      {cap?.status === "processing" && <Loading label="Claude is reading your update. This usually takes a few seconds." />}
      {cap?.status === "failed" && <Notice tone="danger">Couldn't process this update: {cap.error ?? "unknown error"}. You can retry it from Settings → AI activity.</Notice>}
      {cap && cap.status === "needs_class" && <AskClass capture={cap} />}
      {cap && cap.result && ["ready", "applied", "partial", "rejected"].includes(cap.status) && <Preview capture={cap} onDone={onClose} />}
    </Dialog>
  );
}

function Loading({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-3 py-8 text-sm text-fg-muted" role="status">
      <Spinner />
      {label}
    </div>
  );
}

export function Notice({ tone, children }: { tone: "warning" | "danger" | "info"; children: ReactNode }) {
  return (
    <div className={cn("flex items-start gap-2 rounded-lg px-3 py-2 text-[13px]", tone === "danger" ? "bg-danger-soft text-danger" : tone === "warning" ? "bg-warning-soft text-warning" : "bg-accent-soft text-accent")}>
      {tone === "info" ? <Info className="mt-0.5 size-3.5 shrink-0" /> : <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />}
      <div>{children}</div>
    </div>
  );
}

function AskClass({ capture }: { capture: CaptureDTO }) {
  const api = useApi();
  const classes = useClasses();
  const [classId, setClassId] = useState("");
  const set = useAiMutation((id: string) => api.ai.captures.setClass(capture.id, id));
  return (
    <div className="flex flex-col gap-3 pb-2">
      {capture.result?.summary && <p className="text-sm">{capture.result.summary}</p>}
      <Notice tone="info">{capture.result?.classQuestion ?? "Which class is this update for?"}</Notice>
      <div className="flex gap-2">
        <Select value={classId} onChange={(e) => setClassId(e.target.value)} aria-label="Class">
          <option value="">Choose a class…</option>
          {classes.data?.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Button variant="primary" disabled={!classId} loading={set.isPending} onClick={() => set.mutate(classId)}>
          Continue
        </Button>
      </div>
    </div>
  );
}

interface Draft {
  include: boolean;
  resolution?: Resolution;
  title: string;
  type: string;
  classId: string;
  dueDate: string;
  dueTime: string;
  dueCertainty: string;
}

const draftOf = (i: Item): Draft => ({
  include: i.status === "pending" && i.match.outcome !== "conflict",
  resolution: i.match.outcome === "conflict" ? "use_new" : i.match.outcome === "possible_duplicate" ? "same" : undefined,
  title: i.title,
  type: i.type,
  classId: i.classId ?? "",
  dueDate: i.dueDate ?? "",
  dueTime: i.dueTime ?? "",
  dueCertainty: i.dueCertainty,
});

function Preview({ capture, onDone }: { capture: CaptureDTO; onDone: () => void }) {
  const api = useApi();
  const r = capture.result!;
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => Object.fromEntries(r.items.map((i) => [i.key, draftOf(i)])));
  useEffect(() => {
    setDrafts((d) => Object.fromEntries(r.items.map((i) => [i.key, d[i.key] ?? draftOf(i)])));
  }, [r.items]);
  const [applied, setApplied] = useState<string[] | null>(null);
  const apply = useAiMutation((items: CaptureItemDecision[]) => api.ai.captures.apply(capture.id, items), {
    success: (res) => (res.applied.length ? `Saved ${res.applied.length} item${res.applied.length > 1 ? "s" : ""}` : "Nothing saved"),
  });
  const pending = r.items.filter((i) => i.status === "pending");

  const decisions = (all?: boolean): CaptureItemDecision[] =>
    pending.map((i) => {
      const d = drafts[i.key]!;
      const edits: CaptureItemDecision["edits"] = {};
      if (d.title !== i.title) edits.title = d.title;
      if (d.type !== i.type) edits.type = d.type;
      if ((d.classId || null) !== i.classId) edits.classId = d.classId || null;
      if ((d.dueDate || null) !== i.dueDate || (d.dueTime || null) !== i.dueTime) Object.assign(edits, { dueDate: d.dueDate || null, dueTime: d.dueTime || null });
      if (d.dueCertainty !== i.dueCertainty) edits.dueCertainty = d.dueCertainty;
      return { key: i.key, approve: all ?? d.include, resolution: d.resolution, edits: Object.keys(edits).length ? edits : undefined };
    });

  if (applied) {
    return (
      <div className="flex flex-col gap-3 pb-2">
        <p className="text-sm font-medium">Saved to your planner</p>
        <ul className="list-disc pl-5 text-sm text-fg-muted">{applied.length ? applied.map((a) => <li key={a}>{a}</li>) : <li>Nothing was saved.</li>}</ul>
        <div className="flex justify-end">
          <Button variant="primary" onClick={onDone}>
            Done
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 pb-2">
      <div>
        <p className="text-sm">{r.summary}</p>
        {!!r.topicsCovered.length && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-fg-muted">
            Covered:
            {r.topicsCovered.map((t) => (
              <Badge key={t}>{t}</Badge>
            ))}
          </div>
        )}
        {!!r.announcements.length && <p className="mt-2 text-[13px] text-fg-muted">Announcements: {r.announcements.join(" · ")}</p>}
      </div>
      {!r.items.length && <p className="text-sm text-fg-muted">No assignments, tests or deadlines found. The update is saved to this class's history.</p>}
      {r.items.map((i) => (
        <ItemCard key={i.key} item={i} draft={drafts[i.key]!} onChange={(d) => setDrafts((all) => ({ ...all, [i.key]: { ...all[i.key]!, ...d } }))} />
      ))}
      {!!r.questions.length && <Notice tone="info">{r.questions.join(" ")}</Notice>}
      {pending.length > 0 ? (
        <div className="sticky bottom-0 -mx-5 flex flex-wrap justify-end gap-2 border-t border-border bg-surface px-5 pt-3">
          <Button variant="ghost" onClick={() => apply.mutate(decisions(false), { onSuccess: () => onDone() })} disabled={apply.isPending}>
            Reject all
          </Button>
          <Button onClick={() => apply.mutate(decisions(), { onSuccess: (res) => setApplied(res.applied) })} loading={apply.isPending}>
            Save selected ({pending.filter((i) => drafts[i.key]?.include).length})
          </Button>
          <Button variant="primary" onClick={() => apply.mutate(decisions(true), { onSuccess: (res) => setApplied(res.applied) })} disabled={apply.isPending}>
            Approve all
          </Button>
        </div>
      ) : (
        <div className="flex justify-end">
          <Button variant="primary" onClick={onDone}>
            Close
          </Button>
        </div>
      )}
      {apply.isError && <Notice tone="danger">{errorText(apply.error)}</Notice>}
    </div>
  );
}

const OUTCOME: Record<string, { label: string; tone: "neutral" | "accent" | "warning" | "danger" | "success" }> = {
  new: { label: "New", tone: "accent" },
  duplicate: { label: "Already in planner", tone: "neutral" },
  deadline_change: { label: "Updates existing", tone: "warning" },
  conflict: { label: "Date conflict", tone: "danger" },
  possible_duplicate: { label: "Possible duplicate", tone: "warning" },
};

function ItemCard({ item, draft, onChange }: { item: Item; draft: Draft; onChange: (d: Partial<Draft>) => void }) {
  const classes = useClasses();
  const [why, setWhy] = useState(false);
  const done = item.status !== "pending";
  const m = item.match;
  const o = OUTCOME[m.outcome] ?? OUTCOME.new!;
  const current = m.currentDueAt ? new Date(m.currentDueAt).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }) : "no date";
  return (
    <div className={cn("rounded-xl border p-3", done ? "border-border opacity-60" : draft.include ? "border-accent/50 bg-accent-soft/30" : "border-border")}>
      <div className="flex items-start gap-3">
        <input
          type="checkbox"
          className="mt-2 size-4 accent-[var(--color-accent)]"
          checked={done ? item.status === "applied" : draft.include}
          disabled={done}
          onChange={(e) => onChange({ include: e.target.checked })}
          aria-label={`Include ${item.title}`}
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Input className="h-8 min-w-0 flex-1 font-medium" value={draft.title} disabled={done} onChange={(e) => onChange({ title: e.target.value })} aria-label="Title" />
            <Badge tone={o.tone}>{done ? item.status : o.label}</Badge>
            {item.confidence !== "high" && <Badge tone="warning">{item.confidence} confidence</Badge>}
          </div>
          {!done && (
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
              <Select className="h-8" value={draft.type} onChange={(e) => onChange({ type: e.target.value })} aria-label="Type">
                {EXTRACTED_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Select>
              <Select className="h-8" value={draft.classId} onChange={(e) => onChange({ classId: e.target.value })} aria-label="Class">
                <option value="">No class</option>
                {classes.data?.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
              <Input className="h-8" type="date" value={draft.dueDate} onChange={(e) => onChange({ dueDate: e.target.value })} aria-label="Date" />
              <Input className="h-8" type="time" value={draft.dueTime} onChange={(e) => onChange({ dueTime: e.target.value })} aria-label="Time" />
              <Select className="h-8" value={draft.dueCertainty} onChange={(e) => onChange({ dueCertainty: e.target.value })} aria-label="Certainty">
                <option value="confirmed">Confirmed date</option>
                <option value="tentative">Tentative</option>
                <option value="unknown">No date yet</option>
              </Select>
            </div>
          )}
          {m.outcome !== "new" && m.assignmentTitle && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-fg-muted">
              <Link2 className="size-3.5" />
              {m.outcome === "duplicate" && <span>Same as "{m.assignmentTitle}". Saving links this update to it.</span>}
              {m.outcome === "deadline_change" && (
                <span>
                  Moves "{m.assignmentTitle}" from {current} to {item.dueDate ?? "no date"}. The old date is kept in history.
                </span>
              )}
              {m.outcome === "conflict" && !done && (
                <>
                  <span>"{m.assignmentTitle}" is due {current}; this says {item.dueDate}.</span>
                  <Select className="h-7 w-auto" value={draft.resolution} onChange={(e) => onChange({ resolution: e.target.value as Resolution })} aria-label="Resolve conflict">
                    <option value="use_new">Use the new date</option>
                    <option value="keep_current">Keep {current}</option>
                  </Select>
                </>
              )}
              {m.outcome === "possible_duplicate" && !done && (
                <>
                  <span>Might be "{m.assignmentTitle}".</span>
                  <Select className="h-7 w-auto" value={draft.resolution} onChange={(e) => onChange({ resolution: e.target.value as Resolution })} aria-label="Same item?">
                    <option value="same">It's the same item</option>
                    <option value="separate">It's a different item</option>
                  </Select>
                </>
              )}
            </div>
          )}
          {item.uncertainty && <p className="mt-2 text-[13px] text-warning">{item.uncertainty}</p>}
          {(item.topics.length > 0 || item.studyMaterial.length > 0) && (
            <p className="mt-1.5 text-xs text-fg-muted">{[...item.topics, ...item.studyMaterial].join(" · ")}</p>
          )}
          <button className="mt-1.5 inline-flex items-center gap-1 text-xs text-fg-subtle hover:text-fg" onClick={() => setWhy((w) => !w)} aria-expanded={why}>
            <ChevronDown className={cn("size-3 transition-transform", why && "rotate-180")} />
            Why did Claude read it this way?
          </button>
          {why && (
            <div className="mt-1.5 rounded-lg bg-surface-2 p-2 text-xs text-fg-muted">
              <p>{item.interpretation}</p>
              {item.dateEvidence && <p className="mt-1">Date from: "{item.dateEvidence}"</p>}
              {m.note && <p className="mt-1">{m.note}</p>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
