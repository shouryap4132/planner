import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const api = process.env.PC_API_URL ?? "http://127.0.0.1:4000";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { dedupe: ["react", "react-dom", "@tanstack/react-query"] },
  // Same-origin API in dev keeps the session cookie first-party (httpOnly, SameSite=Lax).
  server: {
    port: 5173,
    strictPort: true,
    proxy: { "/v1": { target: api }, "/health": { target: api } },
  },
  build: { sourcemap: true },
});
