import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { Router } from "wouter";
import { ToastProvider } from "@pc/ui";
import { AuthGate } from "./auth.tsx";
import { CaptureProvider } from "./components/Capture.tsx";
import { ComposerProvider } from "./components/editors.tsx";
import { ApiProvider } from "./data/api.tsx";
import { ConflictProvider } from "./data/conflicts.tsx";
import { OfflineProvider } from "./data/offline.tsx";
import { SyncProvider } from "./data/sync.tsx";
import { PlatformProvider, type Platform } from "./platform.tsx";
import { AppShell } from "./shell/AppShell.tsx";
import { ThemeProvider } from "./theme.tsx";

export type { Platform } from "./platform.tsx";
export { getOrCreateClientId } from "./platform.tsx";

/** The whole product UI. Web and desktop render this with their own Platform adapter. */
export function App({ platform }: { platform: Platform }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 30_000, refetchOnWindowFocus: true, retry: 1 },
          mutations: { retry: 0 },
        },
      }),
  );
  return (
    <PlatformProvider platform={platform}>
      <QueryClientProvider client={queryClient}>
        <ApiProvider transport={platform.transport}>
          <ToastProvider>
            <ThemeProvider>
              <AuthGate>
                <ConflictProvider>
                  <OfflineProvider>
                  <SyncProvider>
                    <ComposerProvider>
                      <CaptureProvider>
                        <Router hook={platform.routerHook}>
                          <AppShell />
                        </Router>
                      </CaptureProvider>
                    </ComposerProvider>
                  </SyncProvider>
                  </OfflineProvider>
                </ConflictProvider>
              </AuthGate>
            </ThemeProvider>
          </ToastProvider>
        </ApiProvider>
      </QueryClientProvider>
    </PlatformProvider>
  );
}
