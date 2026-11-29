# Deployment: Supabase (database) + Render (API and web), free tiers

```
Browser ─┐
         ├─► https://<your-service>.onrender.com   (Render free web service:
Windows ─┘                │                          Fastify API + built web app)
                          ▼
                Supabase Postgres (free project)
```

The web app and API share one URL, so the login cookie stays first-party (`HttpOnly; Secure; SameSite=Lax`). The Windows app talks to the same URL. Our own server enforces all access; Supabase is used only as the Postgres database.

## Free-tier trade-offs (check current limits on each provider's pricing page)

- **Render free web services spin down when idle** and take a while (often tens of seconds) to wake on the next request.
  - **Web:** the first load after a quiet period is slow.
  - **Windows app:** offline mode absorbs this. It works from its local copy, queues changes, and syncs once the server is awake. You may briefly see "Offline · N changes saved".
  - **Realtime:** live updates pause while the server sleeps. Clients catch up from the change feed when it wakes, so nothing is missed.
- **Background jobs** (Phase 4 Canvas/Gmail sync) can't rely on an always-on process on the free plan. They'll need an external trigger (e.g. a scheduled job calling an endpoint), designed when we get there.
- **Supabase free projects pause after a period of inactivity.** While paused, the API can't reach the database. Resume the project from the Supabase dashboard; regular use keeps it active.
- **Supabase free tier has limited backups.** For safety, run occasional `pg_dump` exports yourself (see below).

## 1. Supabase

1. Create a project at supabase.com. Choose a region near Render's region (e.g. US West, with Render Oregon), and save the database password in your password manager.
2. **Connect → Connection string → "Session pooler".** Copy the URI. It looks like `postgresql://postgres.<ref>:[YOUR-PASSWORD]@aws-0-<region>.pooler.supabase.com:5432/postgres`. Put your password in it.
   - Use the **session pooler**: the direct `db.<ref>.supabase.co` host is IPv6-only, and Render's free services connect over IPv4.
3. **Database settings → SSL Configuration → Download certificate.** You'll paste the file's contents into Render so the API verifies it's really talking to Supabase.
4. Nothing else to configure. The API creates its tables on first start (migrations), turns on row-level security, and revokes Supabase's public `anon`/`authenticated` roles from the app tables. Supabase's auto-generated REST/GraphQL APIs therefore can't read your data even with the project's public key; this is covered by `apps/api/test/supabase-lockdown.test.ts`.

## 2. GitHub

Render deploys from a Git repository. Create a **private** GitHub repository and push this project to it.

## 3. Render

1. render.com → **New → Blueprint** → connect the GitHub repo. Render reads `render.yaml` and proposes one free web service named `planner`.
2. Fill in the values it asks for:

   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | the Supabase session-pooler URI (with password) |
   | `DATABASE_CA_CERT` | the full contents of the downloaded certificate, including the `BEGIN/END` lines |
   | `REGISTRATION_EMAILS` | your email address (only listed emails can create accounts) |

   Render generates `ENCRYPTION_KEY` automatically. Everything else is set by the blueprint.
3. Deploy. The first build takes a few minutes. When it's live, open `https://<service>.onrender.com` and **create your account**.
4. **Lock registration:** in the Render dashboard set `ALLOW_REGISTRATION=false`, then save (this redeploys). The email allowlist already blocks strangers; this closes registration entirely.

If the deploy log shows `Could not connect to or migrate the database: …`, the message includes the cause:
- **`self-signed certificate` / `certificate`:** `DATABASE_CA_CERT` is missing or incomplete.
- **`password authentication failed`:** the password in `DATABASE_URL` is wrong.
- **`ENOTFOUND` / timeout:** you used the direct host instead of the session pooler, or the Supabase project is paused.

## 4. Windows app pointing at Render

Build the desktop app with your server's URL baked into its main process:

```powershell
$env:PC_API_URL="https://<service>.onrender.com"; pnpm --filter @pc/desktop build
```
```powershell
pnpm --filter @pc/desktop start
```

Sign in with the same account. (A packaged installer is still on the roadmap.)

## Updating

Push to the repo's main branch; Render redeploys automatically and applies new migrations on start.

## Backups (manual, recommended on the free tier)

Requires PostgreSQL client tools. Use the same session-pooler URI:

```powershell
pg_dump "postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres" --no-owner --format=custom --file "planner-$(Get-Date -Format yyyy-MM-dd).dump"
```

## Verified locally before deploying

- Render's exact build command in a clean copy of the repo: frozen lockfile, skips Electron, builds API + web.
- The production bundle with `NODE_ENV=production` on Render-style `PORT`/`RENDER_EXTERNAL_URL`, over the node-postgres driver against a Postgres-protocol server:
  - migrations run on start;
  - the web app and client-side routes are served;
  - the registration allowlist works;
  - cookies are `HttpOnly; Secure; SameSite=Lax`;
  - cross-origin cookie writes are refused;
  - security headers are present.
- **Not verified until you deploy:** the real Supabase connection (TLS with its CA) and Render's build environment itself.
