import { useState, type ReactNode } from "react";
import { Link2, RefreshCw, Trash2 } from "lucide-react";
import type { AutomationConfig, ConnectionDTO, SourceAutomation, SourceKind } from "@pc/shared-types";
import { Badge, Button, Card, Input, Select, Spinner, cn } from "@pc/ui";
import { Notice } from "../components/Capture.tsx";
import { useApi } from "../data/api.tsx";
import { useAiMutation, useAiStatus, useAutomation, useConnections, useJobs } from "../data/ai.ts";

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-[13px] font-medium text-fg-muted">{label}</p>
      {children}
      {hint && <p className="text-xs text-fg-subtle">{hint}</p>}
    </div>
  );
}

function Section({ id, title, description, children }: { id?: string; title: string; description?: string; children: ReactNode }) {
  return (
    <Card className="mb-5 p-5" id={id}>
      <h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>
      {description && <p className="mt-1 text-[13px] text-fg-muted">{description}</p>}
      <div className="mt-4">{children}</div>
    </Card>
  );
}

const STATUS_TONE: Record<ConnectionDTO["status"], "success" | "danger" | "warning" | "neutral"> = {
  connected: "success",
  error: "danger",
  reauth_required: "danger",
  connecting: "warning",
  disconnected: "neutral",
};
const GOOGLE: { kind: "gmail_school" | "gmail_main" | "palomar_email"; label: string; detail: string }[] = [
  { kind: "gmail_school", label: "School Gmail", detail: "Teacher and school announcements" },
  { kind: "gmail_main", label: "Personal Gmail", detail: "Only clearly academic mail is analyzed" },
  { kind: "palomar_email", label: "Palomar email", detail: "Works if Palomar mail is hosted by Google (sign-in shows the Google screen)" },
];

export function ConnectionsSection() {
  const api = useApi();
  const status = useAiStatus();
  const conns = useConnections();
  const [icsUrl, setIcsUrl] = useState("");
  const addIcs = useAiMutation((url: string) => api.integrations.addCanvasIcs(url), { success: () => "Canvas feed connected. Importing now." });
  const startGoogle = useAiMutation((kind: (typeof GOOGLE)[number]["kind"]) => api.integrations.startGoogle(kind));
  const sync = useAiMutation((id: string) => api.integrations.sync(id), { success: () => "Sync started" });
  const remove = useAiMutation((id: string) => api.integrations.remove(id), { success: () => "Disconnected" });
  const google = status.data?.google;

  return (
    <Section id="connections" title="Connections" description="Credentials and private feed links are stored encrypted on the server and never sent to this device.">
      {conns.isPending && <Spinner />}
      {!!conns.data?.length && (
        <div className="mb-4 divide-y divide-border rounded-lg border border-border">
          {conns.data.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-sm">
                  {c.label} {c.account && <span className="text-fg-muted">· {c.account}</span>}
                </p>
                <p className="text-xs text-fg-muted">
                  {c.lastError ? <span className="text-danger">{c.lastError}</span> : c.lastSyncedAt ? `Synced ${new Date(c.lastSyncedAt).toLocaleString()}` : "Waiting for first sync"}
                </p>
              </div>
              <Badge tone={STATUS_TONE[c.status]}>{c.status === "reauth_required" ? "reconnect needed" : c.status}</Badge>
              {c.status === "reauth_required" && c.kind !== "canvas_ics" ? (
                <Button size="sm" variant="primary" onClick={() => startGoogle.mutate(c.kind as "gmail_school", { onSuccess: (r) => window.open(r.url, "_blank") })}>
                  Reconnect
                </Button>
              ) : (
                <Button size="icon" variant="ghost" aria-label={`Sync ${c.label} now`} onClick={() => sync.mutate(c.id)}>
                  <RefreshCw className="size-4" />
                </Button>
              )}
              <Button size="icon" variant="ghost" aria-label={`Disconnect ${c.label}`} onClick={() => confirm(`Disconnect ${c.label}? Imported assignments stay; new updates stop.`) && remove.mutate(c.id)}>
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
        </div>
      )}

      <form
        className="mb-4"
        onSubmit={(e) => {
          e.preventDefault();
          addIcs.mutate(icsUrl, { onSuccess: () => setIcsUrl("") });
        }}
      >
        <Field label="Canvas calendar feed (Poway)" hint="Canvas → Calendar → Calendar Feed → copy the link. It's private, so it's only stored on the server.">
          <div className="flex gap-2">
            <Input value={icsUrl} onChange={(e) => setIcsUrl(e.target.value)} placeholder="https://….instructure.com/feeds/calendars/user_….ics" type="url" />
            <Button type="submit" variant="primary" loading={addIcs.isPending} disabled={icsUrl.trim().length < 10}>
              Connect
            </Button>
          </div>
        </Field>
      </form>

      <div className="divide-y divide-border">
        {GOOGLE.map((g) => (
          <div key={g.kind} className="flex items-center justify-between gap-3 py-2.5">
            <div>
              <p className="text-sm">{g.label}</p>
              <p className="text-xs text-fg-muted">{g.detail}</p>
            </div>
            <Button size="sm" disabled={!google} loading={startGoogle.isPending && startGoogle.variables === g.kind} onClick={() => startGoogle.mutate(g.kind, { onSuccess: (r) => window.open(r.url, "_blank") })}>
              <Link2 className="size-3.5" />
              Connect
            </Button>
          </div>
        ))}
      </div>
      {status.data && !google && (
        <div className="mt-3">
          <Notice tone="info">Gmail connections need a Google OAuth client on the server (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET). See docs/AI_SETUP.md.</Notice>
        </div>
      )}
    </Section>
  );
}

const SOURCE_ROWS: { kind: SourceKind; label: string }[] = [
  { kind: "canvas_ics", label: "Canvas" },
  { kind: "gmail_school", label: "School Gmail" },
  { kind: "palomar_email", label: "Palomar email" },
  { kind: "gmail_main", label: "Personal Gmail" },
  { kind: "class_capture", label: "Class Capture" },
];

export function AutomationSection() {
  const api = useApi();
  const cfg = useAutomation();
  const status = useAiStatus();
  const save = useAiMutation((patch: Parameters<typeof api.ai.automation.update>[0]) => api.ai.automation.update(patch));
  const c = cfg.data;
  const setSource = (kind: SourceKind, patch: Partial<SourceAutomation>) => save.mutate({ sources: { [kind]: patch } } as Partial<AutomationConfig>);

  return (
    <Section
      id="automation"
      title="AI automation"
      description="What Claude may do on its own for each source. Conflicts, unclear classes, tentative dates and anything destructive always wait for your approval."
    >
      {status.data && (
        <p className="mb-4 flex items-center gap-2 text-[13px]">
          <span className={cn("size-2 rounded-full", status.data.claude ? "bg-success" : "bg-danger")} />
          {status.data.claude ? `Claude connected (${status.data.model})` : "Claude not configured on the server (ANTHROPIC_API_KEY)"}
        </p>
      )}
      {!c ? (
        <Spinner />
      ) : (
        <>
          <div className="divide-y divide-border">
            {SOURCE_ROWS.map(({ kind, label }) => {
              const s = c.sources[kind];
              return (
                <div key={kind} className="flex flex-wrap items-center gap-2 py-2.5">
                  <p className="min-w-28 flex-1 text-sm">{label}</p>
                  <Select className="h-8 w-auto" value={s.mode} onChange={(e) => setSource(kind, { mode: e.target.value as SourceAutomation["mode"] })} aria-label={`${label} mode`}>
                    <option value="auto">Apply clear updates</option>
                    <option value="review">Ask me first</option>
                    <option value="off">Ignore</option>
                  </Select>
                  {s.mode === "auto" && (
                    <Select className="h-8 w-auto" value={s.minConfidence} onChange={(e) => setSource(kind, { minConfidence: e.target.value as "high" | "medium" })} aria-label={`${label} confidence`}>
                      <option value="high">Only when certain</option>
                      <option value="medium">Also when fairly sure</option>
                    </Select>
                  )}
                  {kind.startsWith("gmail") && (
                    <label className="flex items-center gap-1.5 text-xs text-fg-muted">
                      <input type="checkbox" checked={s.academicOnly} onChange={(e) => setSource(kind, { academicOnly: e.target.checked })} />
                      Academic mail only
                    </label>
                  )}
                </div>
              );
            })}
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Daily briefing">
              <div className="flex items-center gap-2">
                <input type="checkbox" checked={c.briefings.daily.enabled} onChange={(e) => save.mutate({ briefings: { daily: { enabled: e.target.checked } } })} aria-label="Daily briefing on" />
                <Input className="h-8" type="time" value={c.briefings.daily.at} onChange={(e) => e.target.value && save.mutate({ briefings: { daily: { at: e.target.value } } })} aria-label="Daily briefing time" />
              </div>
            </Field>
            <Field label="Weekly briefing">
              <div className="flex items-center gap-2">
                <input type="checkbox" checked={c.briefings.weekly.enabled} onChange={(e) => save.mutate({ briefings: { weekly: { enabled: e.target.checked } } })} aria-label="Weekly briefing on" />
                <Select className="h-8" value={c.briefings.weekly.weekday} onChange={(e) => save.mutate({ briefings: { weekly: { weekday: Number(e.target.value) } } })} aria-label="Weekly briefing day">
                  {["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((d, i) => (
                    <option key={d} value={i}>
                      {d}
                    </option>
                  ))}
                </Select>
                <Input className="h-8" type="time" value={c.briefings.weekly.at} onChange={(e) => e.target.value && save.mutate({ briefings: { weekly: { at: e.target.value } } })} aria-label="Weekly briefing time" />
              </div>
            </Field>
            <Field label="Deadline reminders">
              <Select className="h-8" value={c.dueReminderHours} onChange={(e) => save.mutate({ dueReminderHours: Number(e.target.value) })}>
                <option value={0}>Off</option>
                <option value={12}>12 hours before</option>
                <option value={24}>24 hours before</option>
                <option value={48}>2 days before</option>
              </Select>
            </Field>
            <Field label="Study sessions" hint={c.autoScheduleStudy ? "Added to free time with your scheduled briefings, never over existing events." : "Suggested on Today; added only when you click."}>
              <label className="flex h-8 items-center gap-2 text-[13px]">
                <input type="checkbox" checked={c.autoScheduleStudy} onChange={(e) => save.mutate({ autoScheduleStudy: e.target.checked })} />
                Add suggested study sessions automatically
              </label>
            </Field>
          </div>
        </>
      )}
    </Section>
  );
}

const JOB_LABEL: Record<string, string> = { process_item: "Process update", process_capture: "Class Capture", sync_source: "Sync source", briefing: "Briefing" };

export function ActivitySection() {
  const api = useApi();
  const jobs = useJobs();
  const retry = useAiMutation((id: string) => api.ai.jobs.retry(id), { success: () => "Retrying" });
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Section id="ai-activity" title="AI activity" description="Recent background work, with what each step decided. Failed items can be retried safely; they won't create duplicates.">
      {jobs.isPending && <Spinner />}
      {jobs.data && !jobs.data.length && <p className="text-[13px] text-fg-muted">Nothing processed yet.</p>}
      <div className="divide-y divide-border">
        {jobs.data?.slice(0, 20).map((j) => (
          <div key={j.id} className="py-2">
            <div className="flex items-center gap-2">
              <button className="min-w-0 flex-1 truncate text-left text-sm" onClick={() => setOpen(open === j.id ? null : j.id)} aria-expanded={open === j.id}>
                {JOB_LABEL[j.kind] ?? j.kind}
                <span className="ml-2 text-xs text-fg-subtle">{new Date(j.updatedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
              </button>
              <Badge tone={j.status === "succeeded" ? "success" : j.status === "dead" ? "danger" : j.status === "failed" ? "warning" : "neutral"}>
                {j.status === "dead" ? "failed" : j.status === "failed" ? `retrying (${j.attempts})` : j.status}
              </Badge>
              {(j.status === "dead" || j.status === "failed") && (
                <Button size="sm" variant="ghost" onClick={() => retry.mutate(j.id)}>
                  Retry
                </Button>
              )}
            </div>
            {open === j.id && (
              <div className="mt-1.5 rounded-lg bg-surface-2 p-2 font-mono text-[11px] whitespace-pre-wrap text-fg-muted">
                {j.lastError ? `Error: ${j.lastError}\n` : ""}
                {j.steps?.join("\n") ?? "No step log"}
              </div>
            )}
          </div>
        ))}
      </div>
    </Section>
  );
}
