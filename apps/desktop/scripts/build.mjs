import { build } from "vite";
import { buildOnce } from "./bundle.mjs";

await buildOnce(false);
await build({ configFile: "vite.config.ts", mode: "production" });
console.log("Desktop build ready in apps/desktop/out. Run `pnpm --filter @pc/desktop start` to launch.");
