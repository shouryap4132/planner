import { createContext, useContext, type ReactNode } from "react";
import type { StreamSource, Transport } from "@pc/client";
import type { OfflineState, ThemePreference, UserDTO } from "@pc/shared-types";

/**
 * Everything that differs between the web and desktop shells.
 * The shared app never touches cookies, tokens, IPC, or Electron directly.
 */
export interface Platform {
  kind: "web" | "desktop";
  transport: Transport;
  stream: StreamSource;
  auth: {
    login(email: string, password: string): Promise<UserDTO>;
    register(input: { email: string; password: string; displayName: string }): Promise<UserDTO>;
    logout(): Promise<void>;
  };
  /** Location hook for routing: browser history on web, hash routing for file:// on desktop. */
  routerHook?: () => [string, (to: string, opts?: { replace?: boolean }) => void];
  /** Desktop: keep native window chrome (title bar, menus) in step with the app theme. */
  setNativeTheme?(pref: ThemePreference): void;
  /** Desktop: global Quick Capture shortcut fired from the OS. */
  onQuickCapture?(cb: () => void): () => void;
  /** Desktop: native notifications. */
  notify?(title: string, body?: string): void;
  /** Desktop: local offline store + outbox status, and the user's decisions on unsynced changes. */
  offline?: {
    getState(): Promise<OfflineState | null>;
    onState(cb: (s: OfflineState) => void): () => void;
    resolve(opId: number, action: "retry" | "discard"): Promise<void>;
    retryNow(): void;
  };
  /** Stable per-installation id so a client can recognise its own changes in the sync feed. */
  clientId: string;
}

const Ctx = createContext<Platform | null>(null);

export function PlatformProvider({ platform, children }: { platform: Platform; children: ReactNode }) {
  return <Ctx.Provider value={platform}>{children}</Ctx.Provider>;
}

export function usePlatform(): Platform {
  const p = useContext(Ctx);
  if (!p) throw new Error("PlatformProvider missing");
  return p;
}

export function getOrCreateClientId(prefix: string): string {
  const key = "pc-client-id";
  try {
    const existing = localStorage.getItem(key);
    if (existing) return existing;
    const id = `${prefix}-${crypto.randomUUID()}`;
    localStorage.setItem(key, id);
    return id;
  } catch {
    return `${prefix}-${crypto.randomUUID()}`;
  }
}

export const modKey = () => (typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl");
