import { useEffect, useRef, useState } from "react";
import { ArrowUp, CheckCircle2, Clock, MessageSquarePlus, Sparkles, Trash2, XCircle } from "lucide-react";
import { Link, useParams } from "wouter";
import type { ChatMessageDTO } from "@pc/shared-types";
import { Button, EmptyState, Spinner, Textarea, cn } from "@pc/ui";
import { useApi } from "../data/api.tsx";
import { aiKeys, errorText, useAiStatus, useConversations, useMessages } from "../data/ai.ts";
import { useQueryClient } from "@tanstack/react-query";
import { Notice } from "../components/Capture.tsx";

const EXAMPLES = [
  "What's happening tomorrow?",
  "Do I have any chemistry assignments due?",
  "Plan my week around my upcoming exams.",
  "What did we cover in chemistry last week?",
];

export function Assistant() {
  const api = useApi();
  const qc = useQueryClient();
  const status = useAiStatus();
  const conversations = useConversations();
  const classContext = useParams<{ classId?: string }>().classId ?? null;
  const [active, setActive] = useState<string | null>(null);
  const messages = useMessages(active);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const shown: ChatMessageDTO[] = [...(active ? (messages.data ?? []) : [])];
  if (sending) shown.push({ id: -1, role: "user", text: sending, actions: [], createdAt: new Date().toISOString() });
  useEffect(() => {
    // Braces matter: newer browsers return a Promise from scrollIntoView, which must not become the effect cleanup.
    void bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [shown.length, sending]);

  const send = async (text: string) => {
    const message = text.trim();
    if (!message || sending) return;
    setSending(message);
    setDraft("");
    setError(null);
    try {
      const r = await api.ai.chat.send({ conversationId: active, message, classId: classContext });
      setActive(r.conversationId);
      await qc.invalidateQueries({ queryKey: aiKeys.all });
      // The assistant may have changed records; refresh the planner views too.
      if (r.actions.length) await qc.invalidateQueries();
    } catch (e) {
      setError(errorText(e));
      setDraft(message);
    } finally {
      setSending(null);
    }
  };

  const remove = async (id: string) => {
    await api.ai.chat.remove(id).catch(() => {});
    if (active === id) setActive(null);
    void qc.invalidateQueries({ queryKey: aiKeys.conversations });
  };

  return (
    <div className="flex h-full min-h-0">
      <aside className="hidden w-56 shrink-0 flex-col border-r border-border px-2 py-4 lg:flex">
        <Button variant="secondary" size="sm" className="mx-1 mb-3 justify-center" onClick={() => setActive(null)}>
          <MessageSquarePlus className="size-4" />
          New chat
        </Button>
        <div className="flex flex-col gap-0.5 overflow-y-auto">
          {conversations.data?.map((c) => (
            <div key={c.id} className={cn("group flex items-center rounded-lg", active === c.id ? "bg-surface-3" : "hover:bg-surface-3/60")}>
              <button className="min-w-0 flex-1 truncate px-2.5 py-1.5 text-left text-[13px]" onClick={() => setActive(c.id)}>
                {c.title}
              </button>
              <button className="mr-1 hidden rounded p-1 text-fg-subtle hover:text-danger group-hover:block" onClick={() => remove(c.id)} aria-label={`Delete conversation ${c.title}`}>
                <Trash2 className="size-3.5" />
              </button>
            </div>
          ))}
        </div>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex-1 overflow-y-auto px-4 py-6 md:px-8">
          <div className="mx-auto flex max-w-2xl flex-col gap-4">
            {status.data && !status.data.claude && (
              <Notice tone="warning">Claude isn't connected on the server yet. Add ANTHROPIC_API_KEY to the server environment to enable the assistant.</Notice>
            )}
            {!shown.length && (
              <EmptyState
                icon={<Sparkles className="size-6" />}
                title="Ask about your classes and schedule"
                description="Claude reads your real calendar, assignments, class notes and school email, and can make changes for you."
                action={
                  <div className="flex flex-wrap justify-center gap-2">
                    {EXAMPLES.map((e) => (
                      <Button key={e} size="sm" variant="secondary" onClick={() => send(e)} disabled={!status.data?.claude}>
                        {e}
                      </Button>
                    ))}
                  </div>
                }
              />
            )}
            {shown.map((m) => (
              <Bubble key={m.id} m={m} />
            ))}
            {sending && (
              <div className="flex items-center gap-2 text-[13px] text-fg-muted" role="status">
                <Spinner className="size-3.5" /> Checking your planner…
              </div>
            )}
            {error && <Notice tone="danger">{error}</Notice>}
            <div ref={bottom} />
          </div>
        </div>
        <form
          className="border-t border-border bg-surface/80 px-4 py-3 backdrop-blur md:px-8"
          onSubmit={(e) => {
            e.preventDefault();
            void send(draft);
          }}
        >
          <div className="mx-auto flex max-w-2xl items-end gap-2">
            <Textarea
              data-autofocus
              rows={1}
              className="max-h-40 min-h-10 resize-none py-2"
              value={draft}
              placeholder={classContext ? "Ask about this class…" : "Ask Claude anything about your schedule…"}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send(draft);
                }
              }}
              aria-label="Message"
            />
            <Button type="submit" variant="primary" size="icon" className="size-10" disabled={!draft.trim() || !!sending || !status.data?.claude} aria-label="Send">
              <ArrowUp className="size-4" />
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}

function Bubble({ m }: { m: ChatMessageDTO }) {
  const mine = m.role === "user";
  return (
    <div className={cn("flex flex-col gap-1.5", mine ? "items-end" : "items-start")}>
      <div className={cn("max-w-[85%] rounded-2xl px-3.5 py-2 text-sm whitespace-pre-wrap", mine ? "bg-accent text-accent-fg" : "bg-surface-2 text-fg")}>{m.text}</div>
      {m.actions.map((a, i) => (
        <div key={i} className={cn("flex items-center gap-1.5 text-xs", a.ok ? (a.pending ? "text-warning" : "text-success") : "text-danger")}>
          {a.pending ? <Clock className="size-3.5" /> : a.ok ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}
          {a.summary}
          {a.pending && (
            <Link href="/inbox" className="underline">
              Review
            </Link>
          )}
        </div>
      ))}
    </div>
  );
}
