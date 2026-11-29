// Bundles the Electron main and preload scripts (CommonJS: required for sandboxed preloads).
import * as esbuild from "esbuild";

export const options = (dev) =>
  ["main", "preload"].map((name) => ({
    entryPoints: [`src/${name}/index.ts`],
    outfile: `out/${name}/index.cjs`,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron"],
    sourcemap: dev ? "inline" : false,
    minify: !dev,
    logLevel: "warning",
  }));

export async function buildOnce(dev = false) {
  await Promise.all(options(dev).map((o) => esbuild.build(o)));
}
