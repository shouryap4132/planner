import { existsSync } from "node:fs";
import { resolve } from "node:path";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { SESSION_COOKIE, type ServerEnv } from "@pc/config";
import type { Database } from "@pc/database";
import { resolveSession, type AuthContext } from "./auth/sessions.ts";
import { HttpError, forbidden, unauthorized } from "./lib/errors.ts";
import { RealtimeHub } from "./realtime/hub.ts";
import { registerAuthRoutes } from "./routes/auth.ts";
import { registerEntityRoutes } from "./routes/entities.ts";
import { registerPreferenceRoutes } from "./routes/preferences.ts";
import { registerSyncRoutes } from "./routes/sync.ts";

declare module "fastify" {
  interface FastifyInstance {
    hub: RealtimeHub;
  }
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

const PUBLIC_ROUTES = new Set(["/health", "/v1/auth/login", "/v1/auth/register", "/v1/auth/logout"]);
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export async function buildApp(opts: { db: Database; env: ServerEnv }): Promise<FastifyInstance> {
  const { db, env } = opts;
  const app = Fastify({
    logger:
      env.NODE_ENV === "test"
        ? false
        : {
            level: env.LOG_LEVEL,
            redact: ["req.headers.authorization", "req.headers.cookie", 'res.headers["set-cookie"]'],
          },
    bodyLimit: 1_000_000,
    trustProxy: env.NODE_ENV === "production",
  });

  app.decorate("hub", new RealtimeHub());
  app.decorateRequest("auth", null);

  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cookie);
  // Browsers reach the API same-origin (Vite proxy in dev, @fastify/static in prod); the desktop app
  // calls it from the Electron main process. CORS therefore only admits explicitly configured origins.
  await app.register(cors, { origin: env.webOrigins, credentials: true });
  await app.register(rateLimit, { max: env.NODE_ENV === "test" ? 10_000 : 300, timeWindow: "1 minute" });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.statusCode).send({ error: err.code, message: err.message, ...err.body });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 429) return reply.code(429).send({ error: "rate_limited", message: "Too many requests" });
    if (status && status < 500) {
      return reply.code(status).send({ error: "bad_request", message: (err as Error).message });
    }
    req.log.error(err);
    return reply.code(500).send({ error: "internal", message: "Something went wrong" });
  });

  // Authentication + CSRF protection for every /v1 route.
  app.addHook("onRequest", async (req) => {
    const path = req.url.split("?")[0]!;
    if (!path.startsWith("/v1/")) return;

    const header = req.headers.authorization;
    const bearer = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
    const cookieToken = req.cookies[SESSION_COOKIE];
    const token = bearer ?? cookieToken;

    // Cookies are sent ambiently by browsers, so cookie-authenticated writes must come from a trusted origin.
    if (!bearer && cookieToken && MUTATING.has(req.method)) {
      const origin = req.headers.origin;
      if (origin && !env.webOrigins.includes(origin)) throw forbidden("Untrusted origin");
      if (!origin && req.headers["sec-fetch-site"] === "cross-site") throw forbidden("Untrusted origin");
    }

    if (token) req.auth = await resolveSession(db, token, env.SESSION_TTL_DAYS);
    if (!req.auth && !PUBLIC_ROUTES.has(path)) throw unauthorized();
  });

  app.get("/health", async () => ({ ok: true }));

  registerAuthRoutes(app, db, env);
  registerPreferenceRoutes(app, db);
  registerEntityRoutes(app, db);
  registerSyncRoutes(app, db);

  if (env.WEB_DIST_DIR) {
    const root = resolve(env.WEB_DIST_DIR);
    if (existsSync(root)) {
      await app.register(fastifyStatic, { root, wildcard: false });
      // SPA fallback for client-side routes.
      app.setNotFoundHandler((req, reply) =>
        req.url.startsWith("/v1/") ? reply.code(404).send({ error: "not_found" }) : reply.sendFile("index.html"),
      );
    }
  }

  return app;
}
