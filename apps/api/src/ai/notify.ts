import { and, eq, isNull, sql } from "drizzle-orm";
import { notifications, type Database } from "@pc/database";

export interface NotifyInput {
  kind: "new_item" | "deadline_changed" | "new_exam" | "conflict" | "review" | "sync_error" | "announcement" | "due_soon" | "email" | "briefing" | "job_failed";
  title: string;
  body?: string | null;
  link?: string | null;
  /** Related notifications collapse into one unread entry with a count. */
  groupKey?: string;
  /** Never notify twice for this group key, even after it was read (e.g. one reminder per deadline). */
  once?: boolean;
}

/** Creates a notification, or bumps the unread one in the same group instead of adding another. */
export async function notify(db: Database, userId: string, n: NotifyInput) {
  if (n.groupKey) {
    const [existing] = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, userId), eq(notifications.groupKey, n.groupKey), ...(n.once ? [] : [isNull(notifications.readAt)])))
      .limit(1);
    if (existing && n.once) return existing;
    if (existing) {
      const [row] = await db
        .update(notifications)
        .set({ count: sql`${notifications.count} + 1`, title: n.title, body: n.body ?? existing.body, link: n.link ?? existing.link, updatedAt: new Date() })
        .where(eq(notifications.id, existing.id))
        .returning();
      return row!;
    }
  }
  const [row] = await db
    .insert(notifications)
    .values({ userId, kind: n.kind, title: n.title, body: n.body ?? null, link: n.link ?? null, groupKey: n.groupKey ?? null })
    .returning();
  return row!;
}
