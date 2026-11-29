import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/**
 * The renderer makes no network requests of its own (all API traffic goes through the main
 * process), so production CSP is fully locked down. Dev allows Vite's HMR socket and React
 * Refresh's inline preamble only.
 */
function csp(dev: boolean): Plugin {
  const policy = dev
    ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; connect-src 'self' ws://localhost:5174"
    : "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'";
  return {
    name: "pc-csp",
    transformIndexHtml: (html) =>
      html.replace("<!--CSP-->", `<meta http-equiv="Content-Security-Policy" content="${policy}" />`),
  };
}

export default defineConfig(({ command }) => ({
  root: "src/renderer",
  base: "./",
  plugins: [react(), tailwindcss(), csp(command === "serve")],
  resolve: { dedupe: ["react", "react-dom", "@tanstack/react-query"] },
  server: { port: 5174, strictPort: true },
  build: { outDir: "../../out/renderer", emptyOutDir: true },
}));
