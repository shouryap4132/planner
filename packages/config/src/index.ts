import { z } from "zod";

/**
 * Server-side environment. Never import this from a frontend bundle:
 * it is the only place secrets are read.
 */
const csv = (v: string) => v.split(",").map((s) => s.trim()).filter(Boolean);

const serverEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_HOST: z.string().default("127.0.0.1"),
  /** Explicit port; falls back to PORT (set by Render and most hosts), then 4000. */
  API_PORT: z.coerce.number().int().positive().optional(),
  PORT: z.coerce.number().int().positive().optional(),
  /** postgres://… for a real server (e.g. Supabase). Leave empty to use the embedded PGlite database at PGLITE_DIR. */
  DATABASE_URL: z.string().optional().default(""),
  /**
   * TLS to Postgres. "verify" (default) checks the server certificate, against DATABASE_CA_CERT when
   * given (Supabase signs with its own CA), else the system CAs. "require" encrypts without verifying
   * (not recommended). "disable" is for local databases only.
   */
  DATABASE_SSL: z.enum(["verify", "require", "disable"]).default("verify"),
  /** PEM certificate of the database's CA. Literal "\n" sequences are accepted for single-line env vars. */
  DATABASE_CA_CERT: z.string().optional().default(""),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().max(50).default(5),
  PGLITE_DIR: z.string().default(".data/pglite"),
  /** Comma-separated browser origins allowed to call the API with cookies. */
  WEB_ORIGINS: z.string().optional(),
  /** Public URL Render assigns to the service; used as the web origin when WEB_ORIGINS is unset. */
  RENDER_EXTERNAL_URL: z.string().optional(),
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(30),
  /** Login/registration attempts allowed per IP per minute. */
  AUTH_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(10),
  ALLOW_REGISTRATION: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  /** Optional comma-separated allowlist: only these emails may register. Strongly recommended on a public URL. */
  REGISTRATION_EMAILS: z.string().optional().default(""),
  /** Optional absolute or API-relative path to the built web app, served same-origin by the API. */
  WEB_DIST_DIR: z.string().optional().default(""),
  /** 32-byte base64 key used to encrypt OAuth tokens and private feed URLs at rest. */
  ENCRYPTION_KEY: z.string().optional().default(""),
  ANTHROPIC_API_KEY: z.string().optional().default(""),
  /** Claude model for extraction, chat and briefings. */
  AI_MODEL: z.string().default("claude-opus-5-5"),
  /** Run the background job worker and scheduler in this process (off in tests, which drive it directly). */
  AI_WORKER: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),
  /** Google OAuth client for Gmail (and Google-hosted school mail). Both are needed to connect accounts. */
  GOOGLE_CLIENT_ID: z.string().optional().default(""),
  GOOGLE_CLIENT_SECRET: z.string().optional().default(""),
  /** Public base URL of this API, used for OAuth redirects. Falls back to RENDER_EXTERNAL_URL, then localhost. */
  PUBLIC_URL: z.string().optional().default(""),
  /** Shared secret for POST /v1/cron/tick, so an external scheduler can wake a sleeping free-tier server. */
  CRON_SECRET: z.string().optional().default(""),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

type Parsed = z.infer<typeof serverEnvSchema>;
export type ServerEnv = Omit<Parsed, "API_PORT" | "WEB_ORIGINS" | "AI_WORKER"> & {
  API_PORT: number;
  AI_WORKER: boolean;
  /** Base URL for OAuth redirects (no trailing slash). */
  publicUrl: string;
  webOrigins: string[];
  registrationEmails: string[];
  databaseCaCert: string;
};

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
  const origins = env.WEB_ORIGINS
    ? csv(env.WEB_ORIGINS)
    : env.RENDER_EXTERNAL_URL
      ? [env.RENDER_EXTERNAL_URL.replace(/\/$/, "")]
      : ["http://localhost:5173", "http://127.0.0.1:5173"];
  return {
    ...env,
    API_PORT: env.API_PORT ?? env.PORT ?? 4000,
    AI_WORKER: env.AI_WORKER ?? env.NODE_ENV !== "test",
    publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || `http://127.0.0.1:${env.API_PORT ?? env.PORT ?? 4000}`).replace(/\/$/, ""),
    webOrigins: origins,
    registrationEmails: csv(env.REGISTRATION_EMAILS).map((e) => e.toLowerCase()),
    databaseCaCert: env.DATABASE_CA_CERT.replace(/\\n/g, "\n").trim(),
  };
}

export const SESSION_COOKIE = "pc_session";
export const CLIENT_ID_HEADER = "x-pc-client-id";
