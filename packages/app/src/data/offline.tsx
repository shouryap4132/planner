import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { OfflineIssue, OfflineState } from "@pc/shared-types";
import { Button, Dialog, useToast } from "@pc/ui";
import { usePlatform } from "../platform.tsx";
import { ChangeTable } from "./conflicts.tsx";
import { qk } from "./queries.ts";

interface OfflineCtx {
  /** null on platforms without an offline store (web). */
  state: OfflineState | null;
  openReview: () => void;
}
const Ctx = createContext<OfflineCtx>({ state: null, openReview: () => {} });
export const useOffline = () => useContext(Ctx);

/**
 * Mirrors the desktop outbox. Whenever queued changes land (or a decision is made) every query is
 * refreshed, so the screen moves from the optimistic local view to the server's confirmed data.
 */
export function OfflineProvider({ children }: { children: ReactNode }) {
  const platform = usePlatform();
  const qc = useQueryClient();
  const toast = useToast();
  const [state, setState] = useState<OfflineState | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const prev = useRef<OfflineState | null>(null);

  useEffect(() => {
    const offline = platform.offline;
    if (!offline) return;
    const apply = (s: OfflineState | null) => {
      if (!s) return;
      const before = prev.current;
      prev.current = s;
      setState(s);
      if (!before) return;
      const drained = before.pending > 0 && s.pending < before.pending;
      const reconnected = !before.online && s.online;
      const newIssues = s.issues.length > before.issues.length;
      // Refresh data, but not the session: reconnecting does not change who is signed in.
      if (drained || reconnected || s.issues.length !== before.issues.length) {
        void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== qk.me[0] });
      }
      if (before.pending > 0 && s.pending === 0 && !s.syncing && s.issues.length === 0) {
        toast({ tone: "success", message: "All offline changes are synced" });
      }
      if (newIssues) {
        toast({
          tone: "danger",
          message: `${s.issues.length} offline change${s.issues.length > 1 ? "s need" : " needs"} your review`,
          action: { label: "Review", run: () => setReviewing(true) },
        });
      }
    };
    const off = offline.onState(apply);
    void offline.getState().then(apply);
    return off;
  }, [platform, qc, toast]);

  return (
    <Ctx.Provider value={{ state, openReview: () => setReviewing(true) }}>
      {children}
      {state && <ReviewDialog open={reviewing && state.issues.length > 0} issues={state.issues} onClose={() => setReviewing(false)} />}
    </Ctx.Provider>
  );
}

function ReviewDialog({ open, issues, onClose }: { open: boolean; issues: OfflineIssue[]; onClose: () => void }) {
  const platform = usePlatform();
  const [busy, setBusy] = useState<number | null>(null);
  const issue = issues[0];
  if (!issue) return null;
  const act = async (action: "retry" | "discard") => {
    setBusy(issue.opId);
    await platform.offline?.resolve(issue.opId, action);
    setBusy(null);
  };
  const conflict = issue.kind === "conflict";
  const extra = issue.queuedForRecord > 1 ? ` (and ${issue.queuedForRecord - 1} later change${issue.queuedForRecord > 2 ? "s" : ""} to it)` : "";

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={issues.length > 1 ? `Offline changes to review (${issues.length})` : "Offline change to review"}
      footer={
        <>
          <Button onClick={() => void act("discard")} loading={busy === issue.opId} data-autofocus>
            {conflict ? "Keep latest" : "Discard my change"}
          </Button>
          <Button variant="primary" onClick={() => void act("retry")} disabled={busy === issue.opId}>
            {conflict ? "Apply my change" : "Try again"}
          </Button>
        </>
      }
    >
      <p className="text-sm font-medium">{issue.label}</p>
      <p className="mt-1 mb-4 text-[13px] text-fg-muted">
        {issue.message}. Your change is saved on this computer and nothing has been overwritten.
        {conflict
          ? ` "Keep latest" drops your change${extra}; "Apply my change" saves it over the latest version.`
          : ` "Discard" removes your change${extra}.`}
      </p>
      <ChangeTable mine={issue.mine} current={issue.current} />
    </Dialog>
  );
}
