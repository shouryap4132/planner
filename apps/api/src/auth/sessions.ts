import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { sessions, users, type Database } from "@pc/database";

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function createSession(
  db: Database,
  userId: string,
  clientKind: "web" | "desktop",
  userAgent: string | undefined,
  ttlDays: number,
) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + ttlDays * 86_400_000);
  await db.insert(sessions).values({
    userId,
    tokenHash: hashToken(token),
    clientKind,
    userAgent: userAgent?.slice(0, 300),
    expiresAt,
  });
  return { token, expiresAt };
}

export interface AuthContext {
  sessionId: string;
  user: { id: string; email: string; displayName: string; createdAt: Date };
}

const TOUCH_INTERVAL_MS = 60 * 60 * 1000;

export async function resolveSession(db: Database, token: string, ttlDays: number): Promise<AuthContext | null> {
  const now = new Date();
  const [row] = await db
    .select({
      sessionId: sessions.id,
      lastSeenAt: sessions.lastSeenAt,
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      createdAt: users.createdAt,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, hashToken(token)), isNull(sessions.revokedAt), gt(sessions.expiresAt, now)))
    .limit(1);
  if (!row) return null;
  // Sliding expiry, written at most hourly to keep reads cheap.
  if (now.getTime() - row.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    await db
      .update(sessions)
      .set({ lastSeenAt: now, expiresAt: new Date(now.getTime() + ttlDays * 86_400_000) })
      .where(eq(sessions.id, row.sessionId));
  }
  return {
    sessionId: row.sessionId,
    user: { id: row.id, email: row.email, displayName: row.displayName, createdAt: row.createdAt },
  };
}

export async function revokeSession(db: Database, sessionId: string) {
  await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, sessionId));
}
