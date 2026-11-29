import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { SESSION_COOKIE, type ServerEnv } from "@pc/config";
import { userPreferences, users, type Database } from "@pc/database";
import type { UserDTO } from "@pc/shared-types";
import { loginInput, registerInput } from "@pc/validation";
import { dummyHash, hashPassword, verifyPassword } from "../auth/password.ts";
import { createSession, revokeSession } from "../auth/sessions.ts";
import { HttpError, forbidden } from "../lib/errors.ts";
import { parse } from "../lib/validate.ts";

const toUserDTO = (u: { id: string; email: string; displayName: string; createdAt: Date }): UserDTO => ({
  id: u.id,
  email: u.email,
  displayName: u.displayName,
  createdAt: u.createdAt.toISOString(),
});

export function registerAuthRoutes(app: FastifyInstance, db: Database, env: ServerEnv) {
  const authLimit = { config: { rateLimit: { max: env.AUTH_RATE_LIMIT_PER_MIN, timeWindow: "1 minute" } } };

  const issue = async (
    reply: FastifyReply,
    user: { id: string },
    client: "web" | "desktop",
    userAgent: string | undefined,
  ) => {
    const { token, expiresAt } = await createSession(db, user.id, client, userAgent, env.SESSION_TTL_DAYS);
    if (client === "web") {
      reply.setCookie(SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: "lax",
        secure: env.NODE_ENV === "production",
        path: "/",
        expires: expiresAt,
      });
      return {};
    }
    // Desktop: the Electron main process stores this with OS-level encryption (safeStorage).
    return { token, expiresAt: expiresAt.toISOString() };
  };

  app.post("/v1/auth/register", authLimit, async (req, reply) => {
    if (!env.ALLOW_REGISTRATION) throw forbidden("Registration is disabled on this server");
    const input = parse(registerInput, req.body);
    if (env.registrationEmails.length && !env.registrationEmails.includes(input.email)) {
      throw forbidden("Registration is limited to invited emails");
    }
    const client = (req.body as { client?: string } | null)?.client === "desktop" ? "desktop" : "web";
    const passwordHash = await hashPassword(input.password);
    const user = await db.transaction(async (tx) => {
      const [existing] = await tx.select({ id: users.id }).from(users).where(eq(users.email, input.email));
      if (existing) throw new HttpError(409, "email_taken", "An account with that email already exists");
      const [user] = await tx
        .insert(users)
        .values({ email: input.email, passwordHash, displayName: input.displayName })
        .returning();
      await tx.insert(userPreferences).values({ userId: user!.id });
      return user!;
    });
    reply.code(201);
    return { user: toUserDTO(user), ...(await issue(reply, user, client, req.headers["user-agent"])) };
  });

  app.post("/v1/auth/login", authLimit, async (req, reply) => {
    const input = parse(loginInput, req.body);
    const [user] = await db.select().from(users).where(eq(users.email, input.email)).limit(1);
    const ok = await verifyPassword(input.password, user?.passwordHash ?? (await dummyHash()));
    if (!user || !ok) throw new HttpError(401, "invalid_credentials", "Email or password is incorrect");
    return { user: toUserDTO(user), ...(await issue(reply, user, input.client, req.headers["user-agent"])) };
  });

  app.post("/v1/auth/logout", async (req, reply) => {
    if (req.auth) await revokeSession(db, req.auth.sessionId);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    reply.code(204);
  });

  app.get("/v1/me", async (req) => ({ user: toUserDTO(req.auth!.user) }));
}
