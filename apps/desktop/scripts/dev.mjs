// Dev runner: Vite for the renderer (HMR), esbuild watch for main/preload, and Electron restarted
// whenever the main or preload bundle changes.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import * as esbuild from "esbuild";
import { createServer } from "vite";
import { options } from "./bundle.mjs";

const require = createRequire(import.meta.url);
const electronPath = require("electron");

const server = await createServer({ configFile: "vite.config.ts" });
await server.listen();
const rendererUrl = server.resolvedUrls?.local[0] ?? "http://localhost:5174/";

let child = null;
let restarting = false;
const launch = () => {
  child = spawn(electronPath, ["."], {
    stdio: "inherit",
    env: { ...process.env, PC_RENDERER_URL: rendererUrl, ELECTRON_ENABLE_LOGGING: "1" },
  });
  child.on("exit", (code) => {
    if (restarting) return;
    // Closing the window ends the dev session.
    void server.close();
    process.exit(code ?? 0);
  });
};
const restart = () => {
  if (!child) return launch();
  restarting = true;
  child.once("exit", () => {
    restarting = false;
    launch();
  });
  child.kill();
};

let ready = 0;
const restartPlugin = {
  name: "restart-electron",
  setup(build) {
    build.onEnd((result) => {
      if (result.errors.length) return;
      // Wait for both bundles on startup, then restart on any later rebuild.
      if (ready < 2) {
        if (++ready === 2) launch();
      } else restart();
    });
  },
};

for (const opts of options(true)) {
  const ctx = await esbuild.context({ ...opts, plugins: [restartPlugin] });
  await ctx.watch();
}

const stop = () => {
  child?.kill();
  void server.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
