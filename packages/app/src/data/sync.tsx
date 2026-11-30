import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { SyncEngine, type ConnectionState } from "@pc/client";
import { usePlatform } from "../platform.tsx";
import { useApi } from "./api.tsx";
import { ENTITY_KEYS } from "./queries.ts";

const Ctx = createContext<ConnectionState>("connecting");
export const useConnection = () => useContext(Ctx);

/**
 * Keeps every open client current. Pushed changes invalidate exactly the affected queries;
 * after any reconnect the engine replays the change feed, so edits made while this client was
 * disconnected (on another device) are never missed.
 */
export function SyncProvider({ children }: { children: ReactNode }) {
  const platform = usePlatform();
  const api = useApi();
  const qc = useQueryClient();
  const [state, setState] = useState<ConnectionState>("connecting");

  useEffect(() => {
    const engine = new SyncEngine(
      api,
      platform.stream,
      platform.clientId,
      (changes) => {
        const keys = new Map<string, readonly unknown[]>();
        for (const c of changes) for (const k of ENTITY_KEYS[c.entity]) keys.set(JSON.stringify(k), k);
        for (const k of keys.values()) void qc.invalidateQueries({ queryKey: k });
        // AI work (imports, approvals, captures) arrives as record changes; refresh AI views too.
        if (changes.length) void qc.invalidateQueries({ queryKey: ["ai"] });
      },
      setState,
    );
    // Start from "now": the initial queries already fetched current data.
    void api.sync
      .changes(Number.MAX_SAFE_INTEGER)
      .then((r) => engine.start(r.latestSeq))
      .catch(() => engine.start(0));
    const online = () => engine.nudge();
    const visible = () => document.visibilityState === "visible" && engine.nudge();
    window.addEventListener("online", online);
    document.addEventListener("visibilitychange", visible);
    return () => {
      engine.stop();
      window.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [api, platform, qc]);

  return <Ctx.Provider value={state}>{children}</Ctx.Provider>;
}
