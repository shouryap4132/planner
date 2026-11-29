import type { ChangeDTO } from "@pc/shared-types";

type Listener = (change: ChangeDTO) => void;

/**
 * In-process fan-out of change notifications to a user's connected clients.
 * Single-instance only; swap for Redis pub/sub when the API is horizontally scaled.
 * Clients never rely on this alone: they pull /v1/sync/changes after (re)connecting.
 */
export class RealtimeHub {
  private listeners = new Map<string, Set<Listener>>();

  subscribe(userId: string, fn: Listener): () => void {
    let set = this.listeners.get(userId);
    if (!set) this.listeners.set(userId, (set = new Set()));
    set.add(fn);
    return () => {
      set.delete(fn);
      if (set.size === 0) this.listeners.delete(userId);
    };
  }

  publish(userId: string, change: ChangeDTO) {
    for (const fn of this.listeners.get(userId) ?? []) fn(change);
  }

  connectionCount(userId: string) {
    return this.listeners.get(userId)?.size ?? 0;
  }
}
