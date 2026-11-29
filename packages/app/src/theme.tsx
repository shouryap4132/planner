import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import type { PreferencesDTO, ResolvedTheme, ThemePreference } from "@pc/shared-types";
import { applyTheme, cachePreference, onSystemThemeChange, readCachedPreference, resolveTheme, systemTheme } from "@pc/ui";
import { useApi } from "./data/api.tsx";
import { qk } from "./data/queries.ts";
import { usePlatform } from "./platform.tsx";

interface ThemeState {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  setPreference: (p: ThemePreference) => void;
}
const Ctx = createContext<ThemeState | null>(null);
export const useTheme = () => {
  const v = useContext(Ctx);
  if (!v) throw new Error("ThemeProvider missing");
  return v;
};

/**
 * The preference lives in the user profile (synced across devices) and is mirrored to
 * localStorage only so the next launch paints with the right theme before the network answers.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const qc = useQueryClient();
  const platform = usePlatform();
  // Read the session from the cache without registering a second observer on AuthGate's query:
  // an observer with different options could become the one a refetch runs with.
  const signedIn = !!useSyncExternalStore(
    (cb) => qc.getQueryCache().subscribe(cb),
    () => qc.getQueryData(qk.me),
  );
  const prefs = useQuery({ queryKey: qk.preferences, queryFn: () => api.preferences.get(), enabled: signedIn });
  const [local, setLocal] = useState<ThemePreference>(readCachedPreference);
  const [system, setSystem] = useState<ResolvedTheme>(systemTheme);

  // Server value wins whenever it changes (including changes pushed from another device).
  useEffect(() => {
    if (prefs.data) setLocal(prefs.data.theme);
  }, [prefs.data?.theme]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => onSystemThemeChange(setSystem), []);

  const resolved = resolveTheme(local, system);
  useEffect(() => {
    applyTheme(resolved, { animate: true });
    cachePreference(local);
    platform.setNativeTheme?.(local);
  }, [resolved, local, platform]);

  const save = useMutation({
    mutationFn: (theme: ThemePreference) => api.preferences.update({ theme }),
    onSuccess: (p) => qc.setQueryData<PreferencesDTO>(qk.preferences, p),
  });

  const setPreference = useCallback(
    (p: ThemePreference) => {
      setLocal(p); // instant
      if (signedIn) save.mutate(p); // persisted to profile; other devices receive it via sync
    },
    [save, signedIn],
  );

  const value = useMemo(() => ({ preference: local, resolved, setPreference }), [local, resolved, setPreference]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
