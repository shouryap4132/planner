import type { Platform } from "@pc/app";
import { createApi, createFetchTransport, type StreamEvent } from "@pc/client";

/**
 * Browser platform: same-origin API, session in an httpOnly cookie that JavaScript cannot read,
 * realtime via EventSource.
 */
export function createWebPlatform(clientId: string): Platform {
  const transport = createFetchTransport({ credentials: "same-origin", clientId });
  const api = createApi(transport);

  return {
    kind: "web",
    clientId,
    transport,
    auth: {
      login: async (email, password) => (await api.auth.login(email, password, "web")).user,
      register: async (input) => (await api.auth.register(input, "web")).user,
      logout: () => api.auth.logout(),
    },
    stream: {
      open({ onEvent, onError }) {
        const es = new EventSource("/v1/sync/stream", { withCredentials: true });
        const emit = (e: StreamEvent) => onEvent(e);
        es.addEventListener("hello", (m) => emit({ type: "hello", latestSeq: JSON.parse((m as MessageEvent).data).latestSeq }));
        es.addEventListener("change", (m) => emit({ type: "change", change: JSON.parse((m as MessageEvent).data) }));
        // The SyncEngine owns reconnection (with catch-up), so disable EventSource's own retry loop.
        es.onerror = () => {
          es.close();
          onError();
        };
        return { close: () => es.close() };
      },
    },
  };
}
