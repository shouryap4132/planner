# Architecture

One product, two shells. The web app and the Windows app render the **same React application** (`packages/app`) against the **same API and database**. The only per-platform code is a small adapter (`Platform`) that says how to reach the network, where the session lives, and which native features exist.

```
          ┌──────────────── apps/web (Vite SPA) ───────────────┐
browser → │ Platform: fetch + httpOnly cookie, EventSource      │──┐
          └─────────────────────────────────────────────────────┘  │   same-origin /v1
                         packages/app  (shared UI)                 ├──────────────► apps/api (Fastify)
          ┌──────────── apps/desktop (Electron) ───────────────┐  │                  │
Windows → │ renderer (sandboxed) ──IPC──► main process          │──┘                  ▼
          │ Platform: window.pc bridge    holds token (DPAPI),  │          PostgreSQL (prod)
          │                               proxies /v1 + SSE     │          PGlite   (dev/test)
          └─────────────────────────────────────────────────────┘
```

## Packages

| Package | Responsibility |
|---|---|
| `packages/shared-types` | Domain constants (statuses, sources, confidence levels) and API DTO types. |
| `packages/validation` | Zod input schemas, used by the API (enforcement) and clients (types). |
| `packages/config` | Server environment parsing. Server-only: the one place secrets are read. |
| `packages/database` | Drizzle schema, SQL migrations (`drizzle/`), `openDatabase()` for Postgres or PGlite. |
| `packages/calendar-core` | Pure date logic: weeks, overlap layout, due-date buckets. Fully unit-tested. |
| `packages/client` | Transport-agnostic API client, `SyncEngine` (realtime + catch-up + reconnect), SSE parser. |
| `packages/ui` | Design system: tokens (light/dark CSS variables), theme runtime, primitives (Button, Dialog, Toasts…). |
| `packages/app` | The application: providers, screens, command palette, editors, sync wiring. |
| `packages/offline` | Desktop offline engine: SQLite cache, persistent outbox, ordered/idempotent replay, conflict queue. |
| `packages/ai-engine` | Automation policy (`decide`): confidence, trust, and permission gate in front of every AI write. |
| `packages/integrations` | The common `Integration` interface and the `NormalizedItem` shape. No implementations yet. |

**Deviation from the suggested stack:** the web app is a Vite SPA rather than Next.js. Both shells then build the identical `packages/app` with the same bundler, so there is no SSR/RSC split to maintain twice, and the API (not a Next server) owns all server logic and secrets.

## Data and sync

* Every user-owned row has `user_id`, `version`, `created_at`, `updated_at`, and `deleted_at` (soft delete). Every query is scoped by `user_id`, and foreign references (e.g. `classId`) are checked for ownership.
* **Validation:** each entity has one set of field definitions without defaults. Create schemas add defaults; patch schemas never do. Zod 4 applies `.default()` even inside `.partial()`, so deriving patches from create schemas would reset omitted fields; a regression test guards this.
* **Writes are compare-and-swap on `version`.** A client sends `baseVersion`. A stale write gets `409 version_conflict` carrying the current record, and the UI shows both versions side by side ("Keep latest" / "Apply my change"). Editors send only changed fields, so edits to different fields on two devices don't collide.
* Every write appends to **`change_log`** in the same transaction (a per-user monotonically increasing `seq`, with `originClientId`).
* **Realtime:** `GET /v1/sync/stream` (Server-Sent Events) pushes each change. The `SyncEngine` invalidates exactly the affected queries.
* **Catch-up:** after every (re)connect, the engine pulls `GET /v1/sync/changes?since=<seq>`, so nothing is missed while a device was asleep or offline. Reconnects use exponential backoff with jitter, plus immediate retry on `online` / tab-visible.
* The realtime hub is in-process (single API instance). Horizontal scaling means swapping it for Redis pub/sub. Clients don't depend on the hub alone, because catch-up covers any gap.

## Desktop offline mode (`packages/offline`)

The Electron main process puts an `OfflineEngine` between the renderer and the API, backed by SQLite (`node:sqlite`, built into Electron, so there's no native module to compile). There is one database per account: `%APPDATA%/@pc/desktop/offline-<userId>.db`.

* **Reads:** sent to the server when reachable, merged into the local `records` table, then **always answered from the store**. The screen therefore shows one consistent view that includes changes not yet synced. A full list from the server is authoritative for its scope (records missing from it were deleted elsewhere), except records with queued changes, which are protected.
* **Writes:** sent directly when online and nothing is queued ahead (same record, or any pending replay). Otherwise they're applied locally, answered immediately, and appended to the persistent `outbox`.
* **Replay:** runs in order. Edits queued on top of other queued edits are *chained*: they're rebased on the version the server returned for the previous one. Every replayed write is still version-checked.
* **Idempotency:** creates carry client-generated UUIDs, and the API returns the existing record if a replayed create's id is already there. A replayed edit that hits a 409 whose current record already matches the change is treated as a lost response, not a conflict. A delete that hits 404 is already done.
* **Never silent:** an op leaves the outbox only when the server accepts it or the user discards it. A conflict (another device changed the record) or a rejection (e.g. the record was deleted elsewhere) stays queued and appears as "N to review". The review dialog shows both versions; "Apply my change" rebases onto the latest, and "Keep latest" discards it (and says how many later queued edits to that record go too). Later edits to the same record wait behind an unresolved one.
* **Reconnect:** any HTTP response counts as reachable. While offline the engine probes `/health` with backoff from 2 s to 30 s, and also retries on system resume or when the user clicks the sync status. Signing out closes the store without deleting it, so unsynced changes replay on the same account's next sign-in.
* Tests: `apps/api/test/offline.test.ts` drives the engine against the real API and database with a simulated network cut.

## Authentication and security

* Passwords: scrypt (N=2¹⁵, r=8, p=1) with a per-user salt; login timing is equalised for unknown emails.
* Sessions: 256-bit random tokens; only the SHA-256 hash is stored. Sliding 30-day expiry; logout revokes.
* **Web:** `httpOnly`, `SameSite=Lax`, `Secure`-in-production cookie that JavaScript cannot read. Cookie-authenticated writes must come from an allowed `Origin` (CSRF defence).
* **Desktop:** the Electron main process logs in with `client: "desktop"`, receives a bearer token, and stores it encrypted with `safeStorage` (Windows DPAPI). The renderer runs with `contextIsolation`, `sandbox`, no Node integration, and a strict CSP (`connect-src 'none'` in production). It can only call a narrow, validated IPC bridge. The main process refuses token-returning endpoints through the generic proxy, checks the IPC sender, blocks navigation and new windows, and denies web permission prompts.
* Rate limits: 300 requests/min per IP globally, 10/min on login and registration. `@fastify/helmet` headers. Request bodies are capped at 1 MB. Logs redact `authorization` and `cookie`.
* Integration secrets (OAuth tokens, private ICS URLs) live only in `external_sources.encrypted_credentials` (AES-256-GCM with `ENCRYPTION_KEY`, to be implemented in Phase 4) and are never sent to clients.
* External content (emails, feeds) is stored as untrusted text. The `ai-engine` policy treats AI output as proposals: deletes, cross-source conflicts, and overwrites of user edits always require review, whatever the confidence or user settings.

## Theme system

* Preference `system | light | dark` (default `system`) is stored in `user_preferences` and synced like any other record.
* `theme-boot` runs before React and applies the last cached preference from `localStorage`, so there's no flash of the wrong theme.
* Themes are pure CSS-variable swaps (`.dark` on `<html>`), applied synchronously. A temporary class gives a 180 ms colour cross-fade. `System` follows `prefers-color-scheme` live.
* Desktop also sets `nativeTheme.themeSource`, so the Windows title bar and menus match.

## Data model (tables)

`users`, `sessions`, `user_preferences`, `classes`, `assignments` (covers exams, quizzes, projects, readings), `calendar_events`, `notes`, `change_log`. The following are created in the schema for upcoming phases, with no API yet: `external_sources`, `source_refs` (unique `(source_id, external_id)`, which is what prevents duplicate imports and maps canonical records to Google/Canvas items), `sync_runs`, `emails`, `automation_rules`, `review_items`, `notifications`.
