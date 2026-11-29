// Bundles the Electron main and preload scripts (CommonJS: required for sandboxed preloads).
import * as esbuild from "esbuild";

/**
 * The server URL the Windows app talks to, fixed at build time into the MAIN process only
 * (never the renderer). Build for your hosted server with, e.g. in PowerShell:
 *   $env:PC_API_URL="https://planner-xxxx.onrender.com"; pnpm --filter @pc/desktop build
 * A PC_API_URL environment variable at launch still overrides it.
 */
const defaultApiUrl = (process.env.PC_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
if (!/^https?:\/\/[^\s/]+$/.test(defaultApiUrl)) {
  throw new Error(`PC_API_URL must be an origin like https://planner.onrender.com (got "${defaultApiUrl}")`);
}

export const options = (dev) =>
  ["main", "preload"].map((name) => ({
    entryPoints: [`src/${name}/index.ts`],
    outfile: `out/${name}/index.cjs`,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron"],
    define: name === "main" ? { "process.env.PC_DEFAULT_API_URL": JSON.stringify(defaultApiUrl) } : {},
    sourcemap: dev ? "inline" : false,
    minify: !dev,
    logLevel: "warning",
  }));

export async function buildOnce(dev = false) {
  await Promise.all(options(dev).map((o) => esbuild.build(o)));
  console.log(`Desktop app will use API: ${defaultApiUrl}`);
}
