import { resolve } from "node:path";
import { loadServerEnv } from "@pc/config";
import { defaultCaFor, openDatabase } from "@pc/database";
import { buildApp } from "./app.ts";

const env = loadServerEnv();
const handle = env.DATABASE_URL
  ? await openDatabase({
      kind: "postgres",
      url: env.DATABASE_URL,
      ssl: env.DATABASE_SSL,
      ca: env.databaseCaCert || undefined,
      poolMax: env.DATABASE_POOL_MAX,
    })
  : await openDatabase({ kind: "pglite", dir: resolve(env.PGLITE_DIR) });

const app = await buildApp({ db: handle.db, env });

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down");
  await app.close();
  await handle.close();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

await app.listen({ host: env.API_HOST, port: env.API_PORT });
app.log.info(
  `database: ${env.DATABASE_URL ? `postgres (ssl: ${env.DATABASE_SSL}${caLabel()})` : `pglite (${env.PGLITE_DIR})`}`,
);
function caLabel() {
  if (env.DATABASE_SSL !== "verify") return "";
  if (env.databaseCaCert) return ", custom CA";
  return defaultCaFor(new URL(env.DATABASE_URL).hostname) ? ", built-in Supabase CA" : ", system CAs";
}
if (env.NODE_ENV === "production" && env.DATABASE_SSL === "require") {
  app.log.warn("DATABASE_SSL=require encrypts but does not verify the database certificate; prefer verify + DATABASE_CA_CERT.");
}
if (env.ALLOW_REGISTRATION && env.registrationEmails.length === 0 && env.NODE_ENV === "production") {
  app.log.warn("Registration is open to anyone. Set REGISTRATION_EMAILS or ALLOW_REGISTRATION=false.");
}
