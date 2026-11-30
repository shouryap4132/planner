import { useState } from "react";
import { Bell, ChevronDown, Inbox as InboxIcon, Mail } from "lucide-react";
import { Link } from "wouter";
import type { Resolution } from "@pc/client";
import type { ExtractedItem, ReviewItemDTO } from "@pc/shared-types";
import { Badge, Button, Card, EmptyState, SegmentedControl, Select, Spinner, cn } from "@pc/ui";
import { useApi } from "../data/api.tsx";
import { useAiMutation, useEmail, useEmails, useNotifications, useReview } from "../data/ai.ts";
import { useClasses } from "../data/queries.ts";

const SOURCE_LABEL: Record<string, string> = {
  canvas_ics: "Canvas",
  canvas_api: "Canvas",
  gmail_main: "Personal Gmail",
  gmail_school: "School Gmail",
  palomar_email: "Palomar",
  class_capture: "Class Capture",
  manual: "You",
  google_calendar: "Google Calendar",
};

export function Inbox() {
  const [tab, setTab] = useState<"review" | "notifications" | "email">("review");
  const review = useReview();
  return (
    <div className="mx-auto max-w-3xl px-4 py-6 md:px-8 md:py-10">
      <h1 className="mb-1 text-2xl font-semibold tracking-tight">Inbox</h1>
      <p className="mb-5 text-sm text-fg-muted">Things Claude wasn't sure about, changes waiting for your OK, and updates from your sources.</p>
      <SegmentedControl
        ariaLabel="Inbox sections"
        value={tab}
        onChange={setTab}
        options={[
          { value: "review", label: `To review${review.data?.length ? ` (${review.data.length})` : ""}` },
          { value: "notifications", label: "Notifications" },
          { value: "email", label: "School email" },
        ]}
      />
      <div className="mt-5">
        {tab === "review" && <ReviewList />}
        {tab === "notifications" && <Notifications />}
        {tab === "email" && <Emails />}
      </div>
    </div>
  );
}

function ReviewList() {
  const review = useReview();
  if (review.isPending) return <Spinner />;
  if (!review.data?.length) return <EmptyState icon={<InboxIcon className="size-6" />} title="Nothing waiting for you" description="Uncertain dates, conflicts between sources and deletions will show up here for approval." />;
  return (
    <div className="flex flex-col gap-3">
      {review.data.map((r) => (
        <ReviewCard key={r.id} r={r} />
      ))}
    </div>
  );
}

function ReviewCard({ r }: { r: ReviewItemDTO }) {
  const api = useApi();
  const classes = useClasses();
  const [classId, setClassId] = useState("");
  const [open, setOpen] = useState(false);
  const decide = useAiMutation((body: { decision: "approve" | "reject"; resolution?: Resolution; edits?: { classId: string } }) => api.ai.review.decide(r.id, body), {
    success: (res) => res.summary,
  });
  const item = (r.proposal as { item?: ExtractedItem }).item;
  const klass = item?.classId ? classes.data?.find((c) => c.id === item.classId) : null;
  const current = item?.match.currentDueAt ? new Date(item.match.currentDueAt).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }) : null;
  const act = (body: Parameters<typeof decide.mutate>[0]) => decide.mutate(body);

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-sm font-medium">{r.title}</p>
        {r.sourceKind && <Badge>{SOURCE_LABEL[r.sourceKind] ?? r.sourceKind}</Badge>}
        {r.confidence && r.confidence !== "high" && <Badge tone="warning">{r.confidence} confidence</Badge>}
      </div>
      {r.reason && <p className="mt-1 text-[13px] text-fg-muted">{r.reason}</p>}
      {item && (
        <p className="mt-2 text-[13px]">
          {item.type} · {klass?.name ?? "no class"} · {item.dueDate ? `${item.dueDate}${item.dueTime ? ` ${item.dueTime}` : ""}` : "no date"}
          {item.dueCertainty !== "confirmed" && <span className="text-warning"> ({item.dueCertainty})</span>}
        </p>
      )}
      {item?.uncertainty && <p className="mt-1 text-[13px] text-warning">{item.uncertainty}</p>}
      {!!r.evidence.length && (
        <>
          <button className="mt-2 inline-flex items-center gap-1 text-xs text-fg-subtle hover:text-fg" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            <ChevronDown className={cn("size-3 transition-transform", open && "rotate-180")} />
            Source and Claude's reasoning
          </button>
          {open && (
            <div className="mt-1.5 rounded-lg bg-surface-2 p-2.5 text-xs text-fg-muted">
              {r.evidence.map((e, i) => (
                <div key={i} className="mb-1.5">
                  <p className="font-medium text-fg">{e.source}</p>
                  <p className="line-clamp-6 whitespace-pre-wrap">{e.text}</p>
                  {e.link?.startsWith("/") && (
                    <Link href={e.link} className="text-accent">
                      Open
                    </Link>
                  )}
                </div>
              ))}
              {item?.interpretation && <p className="mt-1">Claude: {item.interpretation}</p>}
            </div>
          )}
        </>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        {r.kind === "clarification" && (
          <Select className="h-8 w-auto" value={classId} onChange={(e) => setClassId(e.target.value)} aria-label="Class">
            <option value="">Choose class…</option>
            {classes.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        )}
        <Button size="sm" variant="ghost" disabled={decide.isPending} onClick={() => act({ decision: "reject" })}>
          Dismiss
        </Button>
        {r.kind === "conflict" ? (
          <>
            <Button size="sm" disabled={decide.isPending} onClick={() => act({ decision: "approve", resolution: "keep_current" })}>
              Keep {current ?? "current date"}
            </Button>
            <Button size="sm" variant="primary" disabled={decide.isPending} onClick={() => act({ decision: "approve", resolution: "use_new" })}>
              Use {item?.dueDate ?? "new date"}
            </Button>
          </>
        ) : r.kind === "possible_duplicate" ? (
          <>
            <Button size="sm" disabled={decide.isPending} onClick={() => act({ decision: "approve", resolution: "separate" })}>
              It's different
            </Button>
            <Button size="sm" variant="primary" disabled={decide.isPending} onClick={() => act({ decision: "approve", resolution: "same" })}>
              Same item
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant={r.kind === "approval" ? "danger" : "primary"}
            disabled={decide.isPending || (r.kind === "clarification" && !classId)}
            loading={decide.isPending}
            onClick={() => act({ decision: "approve", edits: r.kind === "clarification" ? { classId } : undefined })}
          >
            {r.kind === "approval" ? "Approve" : "Add to planner"}
          </Button>
        )}
      </div>
    </Card>
  );
}

function Notifications() {
  const api = useApi();
  const list = useNotifications();
  const read = useAiMutation((ids?: string[]) => api.ai.notifications.read(ids));
  if (list.isPending) return <Spinner />;
  if (!list.data?.length) return <EmptyState icon={<Bell className="size-6" />} title="No notifications yet" />;
  const unread = list.data.filter((n) => !n.readAt);
  return (
    <div>
      {unread.length > 0 && (
        <div className="mb-3 flex justify-end">
          <Button size="sm" variant="ghost" onClick={() => read.mutate(undefined)}>
            Mark all read
          </Button>
        </div>
      )}
      <Card className="divide-y divide-border">
        {list.data.map((n) => {
          const body = (
            <div className={cn("flex items-start gap-3 px-4 py-3", !n.readAt && "bg-accent-soft/40")}>
              <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", n.readAt ? "bg-transparent" : "bg-accent")} />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">
                  {n.title}
                  {n.count > 1 && <span className="ml-1.5 text-xs text-fg-muted">×{n.count}</span>}
                </p>
                {n.body && <p className="mt-0.5 line-clamp-2 text-[13px] text-fg-muted">{n.body}</p>}
              </div>
              <span className="shrink-0 text-xs text-fg-subtle">{new Date(n.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>
            </div>
          );
          return n.link ? (
            <Link key={n.id} href={n.link} onClick={() => !n.readAt && read.mutate([n.id])} className="block hover:bg-surface-2">
              {body}
            </Link>
          ) : (
            <div key={n.id}>{body}</div>
          );
        })}
      </Card>
    </div>
  );
}

function Emails() {
  const emails = useEmails();
  const [openId, setOpenId] = useState<string | null>(() => (typeof location !== "undefined" ? new URLSearchParams(location.hash.split("?")[1] ?? location.search).get("email") : null));
  const email = useEmail(openId);
  const classes = useClasses();
  if (emails.isPending) return <Spinner />;
  if (!emails.data?.length)
    return <EmptyState icon={<Mail className="size-6" />} title="No email yet" description="Connect your school Gmail in Settings. New messages are read by Claude and filed under your classes." />;
  return (
    <Card className="divide-y divide-border">
      {emails.data.map((m) => (
        <div key={m.id}>
          <button className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-surface-2" onClick={() => setOpenId(openId === m.id ? null : m.id)} aria-expanded={openId === m.id}>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <p className="truncate text-sm font-medium">{m.subject}</p>
                {m.relevant === false && <Badge>not academic</Badge>}
                {m.classId && <Badge tone="accent">{classes.data?.find((c) => c.id === m.classId)?.name ?? "class"}</Badge>}
              </div>
              <p className="truncate text-xs text-fg-muted">
                {m.from} · {SOURCE_LABEL[m.sourceKind]}
              </p>
              {m.summary && <p className="mt-1 text-[13px]">{m.summary}</p>}
            </div>
            <span className="shrink-0 text-xs text-fg-subtle">{new Date(m.receivedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>
          </button>
          {openId === m.id && (
            <div className="border-t border-border bg-surface-2/60 px-4 py-3 text-[13px] whitespace-pre-wrap text-fg-muted">
              {email.isPending ? <Spinner /> : (email.data?.body ?? m.snippet)}
            </div>
          )}
        </div>
      ))}
    </Card>
  );
}
