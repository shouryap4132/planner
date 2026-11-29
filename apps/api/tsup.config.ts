import { cpSync } from "node:fs";
import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/server.ts"],
  format: ["esm"],
  platform: "node",
  target: "node22",
  // Bundle workspace packages (they ship TypeScript source); keep npm deps external.
  noExternal: [/^@pc\//],
  // Database drivers load native/WASM assets relative to their own package; never bundle them.
  external: ["@electric-sql/pglite", "pg", "drizzle-orm"],
  clean: true,
  // Ship SQL migrations next to the bundle so `node dist/server.js` can migrate on start.
  onSuccess: async () => {
    cpSync("../../packages/database/drizzle", "dist/drizzle", { recursive: true });
  },
});
