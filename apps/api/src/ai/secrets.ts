import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { ServerEnv } from "@pc/config";

/**
 * AES-256-GCM for OAuth tokens and private feed URLs at rest. Production requires ENCRYPTION_KEY
 * (enforced by config); development falls back to a fixed, clearly non-secret key.
 */
export class Secrets {
  private key: Buffer;
  constructor(env: Pick<ServerEnv, "ENCRYPTION_KEY" | "NODE_ENV">) {
    const k = Buffer.from(env.ENCRYPTION_KEY || "", "base64");
    if (k.length === 32) this.key = k;
    else if (env.NODE_ENV === "production") throw new Error("ENCRYPTION_KEY must be 32 bytes (base64)");
    else this.key = createHash("sha256").update("planner-development-only-key").digest();
  }

  seal(value: unknown): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
    return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), body.toString("base64")].join(".");
  }

  open<T>(sealed: string): T {
    const [v, iv, tag, body] = sealed.split(".");
    if (v !== "v1" || !iv || !tag || !body) throw new Error("Unrecognized secret format");
    const d = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64"));
    d.setAuthTag(Buffer.from(tag, "base64"));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]).toString("utf8")) as T;
  }
}
