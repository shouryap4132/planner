import { z } from "zod";

/**
 * Server-side environment. Never import this from a frontend bundle:
 * it is the only place secrets are read.
 */
const serverEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_HOST: z.string().default("127.0.0.1"),
  API_PORT: z.coerce.number().int().positive().default(4000),
  /** postgres://… for a real server. Leave empty to use the embedded PGlite database at PGLITE_DIR. */
  DATABASE_URL: z.string().optional().default(""),
  PGLITE_DIR: z.string().default(".data/pglite"),
  /** Comma-separated browser origins allowed to call the API with cookies. */
  WEB_ORIGINS: z.string().default("http://localhost:5173,http://127.0.0.1:5173"),
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(30),
  /** Login/registration attempts allowed per IP per minute. */
  AUTH_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(10),
  ALLOW_REGISTRATION: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  /** Optional absolute or API-relative path to the built web app, served same-origin by the API. */
  WEB_DIST_DIR: z.string().optional().default(""),
  /** 32-byte base64 key used to encrypt OAuth tokens and private feed URLs at rest. */
  ENCRYPTION_KEY: z.string().optional().default(""),
  ANTHROPIC_API_KEY: z.string().optional().default(""),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export type ServerEnv = z.infer<typeof serverEnvSchema> & { webOrigins: string[] };

export function loadServerEnv(source: Record<string, string | undefined> = process.env): ServerEnv {
  const parsed = serverEnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid server environment:\n${z.prettifyError(parsed.error)}`);
  }
  const env = parsed.data;
  if (env.NODE_ENV === "production" && !env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required in production (PGlite is for development only).");
  }
  if (env.NODE_ENV === "production" && Buffer.from(env.ENCRYPTION_KEY, "base64").length !== 32) {
    throw new Error("ENCRYPTION_KEY must be a base64-encoded 32-byte key in production.");
  }
  return {
    ...env,
    webOrigins: env.WEB_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean),
  };
}

export const SESSION_COOKIE = "pc_session";
export const CLIENT_ID_HEADER = "x-pc-client-id";
