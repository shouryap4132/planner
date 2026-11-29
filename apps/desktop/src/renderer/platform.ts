import { useHashLocation } from "wouter/use-hash-location";
import type { Platform } from "@pc/app";
import { ApiError } from "@pc/client";
import type { AuthResult, DesktopBridge } from "../shared/ipc.ts";

declare global {
  interface Window {
    pc: DesktopBridge;
  }
}

function unwrap(r: AuthResult) {
  if (r.ok && r.user) return r.user;
  const b = (r.body ?? {}) as { error?: string; message?: string };
  if (!r.status) throw new Error("Can't reach the server.");
  throw new ApiError(r.status, b.error ?? "error", b.message ?? "Sign-in failed", r.body);
}

/** Desktop platform: every network call goes through the Electron main process via the preload bridge. */
export function createDesktopPlatform(): Platform {
  const pc = window.pc;
  return {
    kind: "desktop",
    clientId: pc.clientId,
    transport: { request: (method, path, body) => pc.api.request(method, path, body) },
    auth: {
      login: async (email, password) => unwrap(await pc.auth.login(email, password)),
      register: async (input) => unwrap(await pc.auth.register(input)),
      logout: () => pc.auth.logout(),
    },
    stream: {
      open({ onEvent, onError }) {
        const offEvent = pc.stream.onEvent(onEvent);
        const offError = pc.stream.onError(onError);
        pc.stream.open();
        return {
          close() {
            offEvent();
            offError();
            pc.stream.close();
          },
        };
      },
    },
    routerHook: useHashLocation,
    setNativeTheme: (pref) => pc.setTheme(pref),
    onQuickCapture: (cb) => pc.onQuickCapture(cb),
    notify: (title, body) => pc.notify(title, body),
    offline: pc.offline,
  };
}
