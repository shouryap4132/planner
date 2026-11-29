import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { Button, Dialog } from "@pc/ui";

interface Conflict {
  label: string;
  mine: Record<string, unknown>;
  current: Record<string, unknown>;
  applyMine: () => void;
}

const Ctx = createContext<{ open: (c: Conflict) => void }>({ open: () => {} });
export const useConflicts = () => useContext(Ctx);

const HIDDEN = new Set(["id", "version", "createdAt", "updatedAt", "baseVersion"]);
const show = (v: unknown) =>
  v === null || v === undefined || v === ""
    ? "—"
    : typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v)
      ? new Date(v).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
      : String(v);
const human = (k: string) => k.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());

/** Shows both versions side by side when an edit collides with a change from another device. */
export function ConflictProvider({ children }: { children: ReactNode }) {
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const open = useCallback((c: Conflict) => setConflict(c), []);
  const close = useCallback(() => setConflict(null), []);

  return (
    <Ctx.Provider value={{ open }}>
      {children}
      <Dialog
        open={!!conflict}
        onClose={close}
        title="Changed on another device"
        footer={
          <>
            <Button onClick={close} data-autofocus>
              Keep latest
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                conflict?.applyMine();
                close();
              }}
            >
              {conflict?.mine.deleted ? "Delete anyway" : "Apply my change"}
            </Button>
          </>
        }
      >
        <p className="mb-4 text-[13px] text-fg-muted">
          This {conflict?.label} was updated elsewhere after you opened it. Nothing has been overwritten. Choose which
          version to keep.
        </p>
        {conflict && <ChangeTable mine={conflict.mine} current={conflict.current} />}
      </Dialog>
    </Ctx.Provider>
  );
}

/** Field-by-field comparison of the latest server version and the user's change. */
export function ChangeTable({ mine, current }: { mine: Record<string, unknown>; current: Record<string, unknown> | null }) {
  const fields = Object.keys(mine).filter((k) => !HIDDEN.has(k));
  return (
    <div className="overflow-hidden rounded-xl border border-border text-[13px]">
      <div className="grid grid-cols-[1fr_1fr_1fr] bg-surface-2 px-3 py-2 font-medium text-fg-muted">
        <span>Field</span>
        <span>Latest</span>
        <span>Your change</span>
      </div>
      {mine.deleted ? (
        <div className="grid grid-cols-[1fr_1fr_1fr] border-t border-border px-3 py-2">
          <span className="text-fg-muted">Record</span>
          <span>{current ? show(current.title ?? current.name) : "Deleted"}</span>
          <span className="text-danger">Deleted</span>
        </div>
      ) : (
        fields.map((k) => (
          <div key={k} className="grid grid-cols-[1fr_1fr_1fr] gap-2 border-t border-border px-3 py-2">
            <span className="text-fg-muted">{human(k)}</span>
            <span className="break-words">{current ? show(current[k]) : "—"}</span>
            <span className="break-words font-medium text-accent">{show(mine[k])}</span>
          </div>
        ))
      )}
    </div>
  );
}
