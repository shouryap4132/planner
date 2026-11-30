# Project Status

_Last updated: 2026-11-30. Milestone 4 (AI intelligence engine) built and tested locally; it needs a redeploy plus your API keys to run live._

## 🧠 Milestone 4: AI intelligence and automation (built; awaiting keys and a redeploy)

Prompt 03. Setup guide: [docs/AI_SETUP.md](docs/AI_SETUP.md).

**Audit first.** The prompt assumed working integrations and a Claude chat. Neither existed: there was only the `decide()` policy gate, an integration interface, and unused tables (`emails`, `review_items`, `notifications`, `source_refs`, `external_sources`, `sync_runs`). Everything below was built on top of those.

### Implemented
- **One reusable pipeline** (`apps/api/src/ai/pipeline.ts`) for email, Canvas and Class Capture:
  - Steps: normalize → relevance → classify/extract (Claude structured output) → class → dates → search existing → duplicates/conflicts → decide → apply or request approval → source refs → history.
  - Each job stores its step log.
- **Dates done safely:**
  - A date is kept only if its quoted wording appears in the source.
  - Vague dates are stored as `tentative`, never `confirmed`.
  - Dates are converted in your timezone, DST included.
  - A reference calendar resolves "next Monday".
  - The sending date is labelled as not-a-deadline.
- **Reconciliation:**
  - One canonical assignment with source refs from Canvas, email and Class Capture.
  - Matching uses exact provider ids first, then title, kind, class and date.
  - Explicit extensions update the record and keep the old date in `record_history`.
  - Disagreements become conflicts for review; nothing is chosen silently.
- **Automation:**
  - Per-source rules sit on top of `decide()`. Defaults from the brief:
    - Canvas and school Gmail: auto.
    - Palomar: auto for clear items.
    - Personal Gmail: review, academic mail only.
  - Always need approval: conflicts, tentative dates, unclear classes, cancellations, and changes to dates you entered.
  - Editable in Settings.
- **Claude tool system:** all 25 tools from the brief, plus `create_event` safeguards.
  - Every tool input is validated with zod.
  - Every query is scoped to the signed-in user.
  - Every call is logged in `ai_tool_calls`.
  - Deletions become approval requests.
  - Events won't be scheduled over existing ones without consent.
  - Chat history is stored as full API content and replayed exactly; a failed turn never corrupts it.
- **Class Capture:** natural-language input, class auto-detection (class page first, otherwise it asks), and a structured preview.
  - In the preview you can approve all or individual items, edit fields, reject, see "why Claude read it this way", and resolve conflicts and duplicates.
  - Nothing is saved before approval. Captures become class history.
- **Academic memory:** relational retrieval of open items, past captures, topics, deadline history, notes and class emails, each labelled with its provenance. Embeddings were not added because structured queries cover the use cases; see limitations.
- **Briefings:** daily and weekly briefings built from database rows.
  - Claude only narrates the facts, and the narrative is optional (facts-only without a key).
  - Generated on schedule or on demand.
  - An unchanged briefing doesn't notify again or call Claude again.
- **Prioritization:** ranking from stored facts only (no invented difficulty), overloaded days, overlaps, and study-session proposals in free time. Proposals are added only on click, or automatically if you enable that setting.
- **Background jobs:** durable `ai_jobs` with idempotency keys.
  - Retries use exponential backoff and give up after 5 attempts with a notification.
  - Stuck jobs are recovered, and retrying never duplicates work.
  - The scheduler runs syncs (every 20 min), deadline reminders (once each) and briefings.
  - `POST /v1/cron/tick` lets a free cron service wake the sleeping server.
- **Notifications:** created for new items and tests, moved deadlines, conflicts, approvals, sync errors, failed jobs, announcements, briefings and reminders. They are grouped with counts and link to the relevant screen.
- **Connectors:**
  - **Canvas ICS:** real parser; the private URL is encrypted; SSRF-guarded fetch (https only, no internal addresses).
  - **Gmail:** OAuth with PKCE, read-only scope, encrypted tokens, incremental sync via history id, re-auth detection. Works for both Gmail accounts, and for Palomar if it's Google-hosted.
- **UI:**
  - Assistant (chat) screen and Inbox (to review, notifications, school email).
  - Class Capture dialog (sidebar, the `C` key, class pages, Ctrl+K).
  - Briefing and Priorities on Today; class update history on class pages.
  - Settings: Connections, AI automation and AI activity (with retry).
  - "Date not confirmed" badges on tasks.
- **Desktop:** app icon, plus Desktop and Start-menu shortcuts (`apps/desktop/scripts/install-shortcuts.ps1`).

### Verified
- **130 automated tests pass** (API 109 · calendar-core 7 · client 6 · AI policy 5 · theme 3).
- The AI tests replace Claude with scripted responses and assert the real database changes:
  - extraction and validation, timezones/DST, class identification;
  - duplicates across three sources, conflicts, deadline changes with history;
  - Class Capture approve/edit/reject, academic memory;
  - automation rules, approvals, notification grouping, user isolation;
  - job retries, backoff, dead-lettering, stale recovery, idempotency;
  - tool chaining, validation and authorization, deletion approval, overlap refusal, chat failure recovery;
  - briefings and priorities;
  - Canvas ICS sync and re-sync;
  - the Gmail OAuth flow and sync against a stubbed Google API.
- Checked in the browser (local dev server):
  - Today shows a briefing and priorities from real data (it found a real event overlap).
  - Class Capture, Settings (a setting saved to the server), Inbox (real deadline reminders), the Assistant, and class pages all render.
  - The phone layout has no horizontal overflow.
  - The SSRF guard rejected an internal feed URL.
- Production bundle smoke test: migrations bundled, AI routes require auth, cron requires its secret, a forged OAuth state is rejected.

### Not verified (needs your credentials)
- **Real Claude responses.** No API key was available, so extraction quality, prompts and tool use against the live model are untested. Tests prove only that our code handles responses correctly.
- **Real Gmail** (needs a Google OAuth client) and **real Canvas feed** (needs your link).
- **Palomar:** provider not verified (see AI_SETUP.md §3).

### Limitations
- Gmail push (Pub/Sub) isn't set up; polling every ~20 min while the server is awake (or woken by cron).
- Google "Testing" apps get 7-day refresh tokens, so Gmail needs reconnecting weekly unless the app is published (which requires Google's review for the Gmail scope).
- Canvas API (token-based) and Google Calendar two-way sync aren't built. Items removed from a Canvas feed are not deleted here.
- No embeddings or semantic search (structured search only).
- Chat replies aren't streamed (a spinner shows while Claude works). The Assistant and Capture need a connection, so they are unavailable offline on desktop.
- The `automation_rules` table is unused; settings live in `user_preferences.automation`.

## ✅ Milestone 3: Deployment (live)

- **Live (2026-11-30):** the Render web service (created by hand from the public GitHub repo, so redeploys are manual) runs against Supabase (us-east-1 session pooler). Checked from outside:
  - `/health` OK and the web app is served;
  - a login query reaches the database (wrong credentials → 401, not 500);
  - the registration allowlist refuses other emails (403);
  - HSTS, nosniff, frame and referrer headers are present.
- Windows app built against the Render URL; Desktop and Start-menu shortcuts installed.

Supabase is the Postgres database. Our API, which also serves the web app, runs as one free Render web service via `render.yaml`. Step-by-step guide: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

- **Supabase-ready database connection:** TLS verified against Supabase's root CA (built in; checked live against the real pooler; `DATABASE_CA_CERT` overrides), session-pooler friendly, small pool, `sslmode` in URLs can't silently weaken TLS, connection errors show the root cause and a hint.
- **Supabase API lockdown (security):** Supabase auto-exposes `public` tables to its `anon`/`authenticated` roles; I confirmed with a simulation that this would leak `users` (password hashes). Fixed with RLS on every table (migration 0001) plus revoked grants on current and future tables (0002). Tests prove both roles are denied and new tables must enable RLS.
- **Registration allowlist** (`REGISTRATION_EMAILS`): only your email can sign up on the public URL.
- **Render specifics:** uses `PORT` and `RENDER_EXTERNAL_URL` automatically.
- **Windows app:** server URL baked into the main process at build time (`PC_API_URL`).
- **Offline engine hardening:** a throwing transport is treated as offline; disposed engines stop probing (this fixed a flaky test).
- **Verified locally:**
  - Render's exact build command in a clean copy of the repo.
  - The production bundle over the node-postgres driver against a Postgres-protocol server: migrations on start; web app and client routes served; allowlist working; `HttpOnly; Secure; SameSite=Lax` cookies; cross-origin writes refused; security headers present.
  - New tests: driver path, TLS options, env handling, allowlist, lockdown.
- **Verified after deploying:** the real Supabase TLS connection (built-in CA) and Render's build.
- **Free-tier trade-offs:** Render sleeps when idle (slow first load; the desktop shows Offline briefly and syncs after). Supabase pauses inactive projects. Phase 4 background sync will need an external scheduler. Backups are manual (`pg_dump`, documented).

**Tests: 63 passing** (API 42 incl. offline engine, Postgres driver and Supabase lockdown · calendar-core 7 · client 6 · AI policy 5 · theme 3).

## ✅ Milestone 2: Desktop offline mode

Verified by automated tests **and** by running the real Windows app while the API process was killed and restarted.

- **Offline engine** (`packages/offline`) in the Electron main process. It uses a SQLite cache and persistent outbox via `node:sqlite` (no native build), with one database per account.
- **Works offline:** browse Today/Calendar/Tasks/Classes from cache; create, edit, complete, and delete; change the theme. Changes apply instantly and are queued.
- **Survives restarts:** closing and reopening the app while offline kept the session, the data, and all 4 queued changes.
- **Automatic sync on reconnect:** the queue replays in order once the server is back (probe backoff 2–30 s, plus system resume and click-to-retry). It replayed 4 real offline changes with no duplicates.
- **Conflicts are never silent:** a change made on another device while this one was offline showed up as "1 to review". The dialog showed both versions; "Apply my change" saved it as v5, and the other device's edit was never silently lost.
- **Safety:** client-generated ids plus idempotent creates on the API; lost responses are detected; edits to records deleted elsewhere are reported, not dropped.
- **UI:** the sidebar shows "Offline · N changes saved" / "Syncing…" / "N to review"; Settings shows the last sync time and warns before sign-out if changes are unsynced (they're kept, not deleted).

### 🐞 Bugs found and fixed during this milestone

1. **Partial edits reset other fields (serious, present since milestone 1).** Zod 4 applies `.default()` inside `.partial()`, so a title-only edit reset assignment `kind`/`status`/`priority`, event `category`/`allDay`, class `color`, and note `body`. Renaming a completed task would have un-completed it. Fixed in `packages/validation`, with a regression test across all entities. **Existing dev data:** the "Unit 4 exam" test record was reset to `assignment / normal` before the fix and was not restored.
2. **App could fall to "Can't reach your calendar server" after reconnecting.** A second observer on the session query (theme provider, `skipToken`) could become the options a full refetch ran with. Fixed: the theme reads the session from the cache, and reconnect refreshes skip the session query.
3. `flush()` returned early for concurrent callers instead of waiting for the in-flight replay. Fixed (shared promise).

## ✅ Milestone 1: Shared desktop + web foundation

- pnpm + Turborepo monorepo; `pnpm dev | dev:web | dev:desktop | build | test | typecheck`.
- Fastify API, PostgreSQL schema + migrations (PGlite in dev/tests), auth (scrypt, hashed sessions, cookie for web / DPAPI-encrypted bearer for desktop), CSRF origin check, rate limits, user isolation, versioned writes with 409 conflicts, change feed + SSE realtime.
- Shared React app for web and Windows: Today, Calendar (week grid / phone agenda), Tasks, Classes, Settings, Ctrl+K palette, shortcuts, Quick Capture (`Ctrl+Shift+Space`).
- Adaptive Light/Dark/System theme, synced across devices, follows the OS live.
- Live sync verified both ways between the Windows app and the browser.
- AI automation policy gate (`packages/ai-engine`) and the integration interface (`packages/integrations`).

## Tests: 52 passing

API 19 · offline engine 12 (against the real API) · calendar-core 7 · client/sync 6 · AI policy 5 · theme 3. Typecheck and production builds are green for all packages.

## ⚠️ Known gaps and caveats

- **Offline cache is not encrypted at rest.** It lives under `%APPDATA%/@pc/desktop`, protected by your Windows account. The session token *is* encrypted (DPAPI). Encrypting the cache is possible later (SQLCipher or field encryption with a DPAPI-wrapped key).
- If the app starts offline **before it has ever synced** that account, there's nothing cached to show; it shows the "can't reach server" screen until it connects once.
- Offline creates of linked records replay in order. If the class create is rejected, the dependent assignment is flagged too (both appear for review).
- The web app has no offline mode (by design for now); edits made while the browser is offline show an error toast and are not queued.
- Electron warns that `safeStorage.isEncryptionAvailable` is deprecated (use the async API).
- Not yet built: Windows installer, tray, automated DB backups, UI/E2E test suite.
- The realtime hub is in-process (single API instance; Redis needed to scale out).
- Dev tooling: `apps/desktop/scripts/verify-cdp.mjs` drives a running desktop app (launched with `--remote-debugging-port=9333`) for manual verification.

## Next up (roadmap order)

1. **Phase 2 remainder:** month view, drag to move/resize events, recurring class meetings, notes UI, Windows installer + tray.
2. **Integrations remainder:** Canvas API, Google Calendar two-way sync via `source_refs`, Gmail push via Pub/Sub, a Palomar connector if it turns out to be Microsoft 365.
3. **Phase 5:** reliability testing against live Claude and Gmail, prompt tuning on real mail, automated backups.
