# Planner: Personal AI Calendar & Academic OS

One calendar ecosystem for Windows and the web: a shared backend, synchronized data, and a single shared UI.

```
apps/
  api/       Fastify API: auth, data, realtime sync (SSE), migrations
  web/       Browser app (Vite + React), responsive down to phones
  desktop/   Windows app (Electron): secure main/preload, Quick Capture, native theme
packages/
  app/  ui/  client/  calendar-core/  shared-types/  validation/  config/  database/  ai-engine/  integrations/
docs/        ARCHITECTURE.md
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design, and [PROJECT_STATUS.md](PROJECT_STATUS.md) for what's done and what's next.

## Requirements

* Node.js 22+ (developed on Node 26)
* pnpm 12 (`npm install -g pnpm`)
* No database install needed for development: the API uses embedded PGlite (real Postgres compiled to WASM) in `apps/api/.data/`. Production uses PostgreSQL via `DATABASE_URL`.

## Setup

```powershell
pnpm install
```

pnpm only runs approved install scripts (`allowBuilds` in `pnpm-workspace.yaml`: `esbuild`, `electron`). If the Electron binary is missing after install, run:

```powershell
node apps/desktop/node_modules/electron/install.js
```

Optional: `copy apps\api\.env.example apps\api\.env` and adjust. All settings have development defaults.

## Commands

| Command | What it does |
|---|---|
| `pnpm dev` | API + web + desktop together |
| `pnpm dev:web` | API + web at http://localhost:5173 |
| `pnpm dev:desktop` | API + Windows app (Vite HMR for the UI; restarts Electron when main/preload change) |
| `pnpm dev:api` | API only, at http://127.0.0.1:4000 |
| `pnpm build` | Production builds: `apps/api/dist`, `apps/web/dist`, `apps/desktop/out` |
| `pnpm test` | All unit and integration tests |
| `pnpm typecheck` | TypeScript across every package |
| `pnpm db:generate` | Generate a SQL migration after editing `packages/database/src/schema.ts` |
| `pnpm db:migrate` | Apply migrations (the API also migrates on start) |

Each app also runs on its own, e.g. `pnpm --filter @pc/web dev`. The desktop app reads `PC_API_URL` (default `http://127.0.0.1:4000`) in the main process.

## Production shape

```powershell
pnpm build
# API serves the web app same-origin (simplest cookie security):
$env:NODE_ENV="production"; $env:DATABASE_URL="postgres://..."; $env:ENCRYPTION_KEY="<base64 32 bytes>"
$env:WEB_DIST_DIR="../web/dist"; $env:WEB_ORIGINS="https://your.domain"
pnpm --filter @pc/api start
```

Back up Postgres with `pg_dump` on a schedule (see PROJECT_STATUS.md, which lists automated backups as open). After creating your account, set `ALLOW_REGISTRATION=false`.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+K` | Command palette (navigate, create, search tasks/classes, switch theme) |
| `N` / `E` | New assignment / new event |
| `Ctrl+1…4` | Today / Calendar / Tasks / Classes (desktop) |
| `Ctrl+Shift+Space` | Quick Capture from anywhere in Windows (desktop) |
| Double-click the week grid | New event at that time |
