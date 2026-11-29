/** IPC contract between the sandboxed renderer (via preload) and the main process. */
import type { StreamEvent } from "@pc/client";
import type { OfflineState, ThemePreference, UserDTO } from "@pc/shared-types";

export const IPC = {
  apiRequest: "pc:api-request",
  login: "pc:auth-login",
  register: "pc:auth-register",
  logout: "pc:auth-logout",
  streamOpen: "pc:stream-open",
  streamClose: "pc:stream-close",
  streamEvent: "pc:stream-event",
  streamError: "pc:stream-error",
  setTheme: "pc:set-theme",
  notify: "pc:notify",
  quickCapture: "pc:quick-capture",
  offlineState: "pc:offline-state",
  offlineGetState: "pc:offline-get-state",
  offlineResolve: "pc:offline-resolve",
  offlineRetry: "pc:offline-retry",
} as const;

export interface AuthResult {
  ok: boolean;
  user?: UserDTO;
  status?: number;
  body?: unknown;
}

/** What the preload exposes as `window.pc`. Deliberately narrow: no Node, no raw ipcRenderer, no tokens. */
export interface DesktopBridge {
  api: { request(method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }> };
  auth: {
    login(email: string, password: string): Promise<AuthResult>;
    register(input: { email: string; password: string; displayName: string }): Promise<AuthResult>;
    logout(): Promise<void>;
  };
  stream: {
    open(): void;
    close(): void;
    onEvent(cb: (e: StreamEvent) => void): () => void;
    onError(cb: () => void): () => void;
  };
  setTheme(pref: ThemePreference): void;
  notify(title: string, body?: string): void;
  onQuickCapture(cb: () => void): () => void;
  offline: {
    getState(): Promise<OfflineState | null>;
    onState(cb: (s: OfflineState) => void): () => void;
    resolve(opId: number, action: "retry" | "discard"): Promise<void>;
    retryNow(): void;
  };
  clientId: string;
}
