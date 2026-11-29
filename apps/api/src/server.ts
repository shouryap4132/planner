import { resolve } from "node:path";
import { loadServerEnv } from "@pc/config";
import { openDatabase } from "@pc/database";
import { buildApp } from "./app.ts";

const env = loadServerEnv();
const handle = env.DATABASE_URL
  ? await openDatabase({ kind: "postgres", url: env.DATABASE_URL })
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
app.log.info(`database: ${env.DATABASE_URL ? "postgres" : `pglite (${env.PGLITE_DIR})`}`);
