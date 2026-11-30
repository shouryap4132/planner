import type { FastifyInstance } from "fastify";
import { loadServerEnv } from "@pc/config";
import { openDatabase, type DbHandle } from "@pc/database";
import { buildApp, type AiOverrides } from "../src/app.ts";

export const WEB_ORIGIN = "http://localhost:5173";

export async function setup(overrides: Record<string, string> = {}, ai?: AiOverrides) {
  const env = loadServerEnv({ NODE_ENV: "test", WEB_ORIGINS: WEB_ORIGIN, AUTH_RATE_LIMIT_PER_MIN: "1000", ...overrides });
  const handle: DbHandle = await openDatabase({ kind: "memory" });
  const app = await buildApp({ db: handle.db, env, ai: ai ?? { llm: null } });
  await app.ready();
  return {
    app,
    db: handle.db,
    close: async () => {
      await app.close();
      await handle.close();
    },
  };
}

let counter = 0;

/** Registers a desktop-style user and returns an authenticated request helper. */
export async function user(app: FastifyInstance, name = "Student") {
  const email = `user${++counter}-${Date.now()}@example.test`;
  const res = await app.inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: { email, password: "correct horse battery", displayName: name, client: "desktop" },
  });
  if (res.statusCode !== 201) throw new Error(`register failed: ${res.body}`);
  const { token, user } = res.json() as { token: string; user: { id: string } };
  const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown, clientId?: string) =>
    app.inject({
      method,
      url,
      payload: payload as never,
      headers: { authorization: `Bearer ${token}`, ...(clientId ? { "x-pc-client-id": clientId } : {}) },
    });
  return { email, token, id: user.id, call };
}
