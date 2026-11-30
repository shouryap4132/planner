# Connecting the AI and your accounts

Everything below is configured on the **server** (your Render service → **Environment**). Keys and tokens never go into the app, the repo, or a chat. After changing environment variables, Render redeploys automatically. After pushing new code, use **Manual Deploy → Deploy latest commit** (the service was created from a public URL, so it doesn't auto-deploy).

| Variable | What it enables | Required? |
|---|---|---|
| `ANTHROPIC_API_KEY` | Claude: Class Capture, email understanding, the assistant, written briefings | Yes, for any AI feature |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Connecting Gmail accounts | For email features |
| `CRON_SECRET` | Lets a free scheduler wake the server so syncs and briefings run on time | Recommended on the free plan |
| `AI_MODEL` | Which Claude model to use (default `claude-opus-5-5`) | Optional |

Canvas needs no server setup: paste your feed link in **Settings → Connections**.

## 1. Claude (Anthropic API key)

1. Go to **console.anthropic.com**, sign in, add a payment method under **Billing** (the API is pay-as-you-go, separate from a Claude.ai subscription), and set a monthly spend limit if you want a hard cap.
2. **API keys → Create key**, name it `planner`, copy it.
3. In Render → your service → **Environment**, add `ANTHROPIC_API_KEY` with that value and save.
4. Check: **Settings → AI automation** in the app should show *Claude connected (claude-opus-5-5)*.

Cost guide (Claude Opus 5.5 is $4 per million input tokens and $20 per million output tokens): one email or Class Capture is a few thousand tokens, roughly a few cents. An assistant question that looks things up uses several calls, roughly 5–20 cents. A written briefing is about a cent. Server-side fallback is enabled, so if the model declines a request for policy reasons the API retries on its default fallback model instead of failing.

## 2. Gmail (Google OAuth client)

Gmail access uses Google sign-in with the read-only scope (`gmail.readonly`). The app can read mail, never send or delete it.

1. Go to **console.cloud.google.com** → create a project named `planner`.
2. **APIs & Services → Library** → enable **Gmail API**.
3. **APIs & Services → OAuth consent screen**: User type **External**, app name `Planner`, your email as support/developer contact. Under **Test users**, add every Gmail address you'll connect (e.g. your personal and school addresses). Leave the app in **Testing**.
4. **Credentials → Create credentials → OAuth client ID** → type **Web application**.
   - **Authorized redirect URI:** `https://<your-service>.onrender.com/v1/integrations/google/callback`
5. Copy the client ID and secret into Render as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
6. In the app: **Settings → Connections → School Gmail → Connect**. A Google window opens; pick the account and allow read access. Repeat for Personal Gmail.

**Known limit of "Testing" mode:** Google expires refresh tokens for apps in Testing after 7 days. When that happens the connection shows **reconnect needed** (and you get a notification); click **Reconnect**. Publishing the app removes this, but Gmail's read scope then requires Google's security review, which isn't practical for a personal app.

**Defaults:** School Gmail applies clear academic updates automatically. Personal Gmail is conservative: only mail that looks academic is sent to Claude, and nothing is created without your approval. Change this in **Settings → AI automation**.

New mail is fetched every ~20 minutes while the server is awake (Gmail push notifications need a Google Pub/Sub topic and aren't set up; polling is the fallback the brief allows).

## 3. Palomar email (verify the provider first)

I haven't assumed how Palomar's mail is hosted. Check on palomar.edu's student email page or by signing in:
- **If signing in shows Google's screen** (Google Workspace), use **Settings → Connections → Palomar email → Connect**. It uses the same Gmail connector. Your Palomar admins may block third-party apps; if Google says the app is blocked, use the forwarding option.
- **If it's Microsoft 365/Outlook**, there's no direct connector yet. Set up automatic forwarding from your Palomar mailbox to your school Gmail; those emails are then processed as school mail.

## 4. Canvas (Poway)

In Canvas: **Calendar → Calendar Feed** (bottom right) → copy the link. In the app: **Settings → Connections → Canvas calendar feed → Connect**. The link is private (anyone with it can read your calendar), so it's stored encrypted on the server and never shown again. Assignments import automatically and match against what you already have; class sessions become calendar events. Courses that don't match an existing class are created as classes.

## 5. Keep it running on the free plan (optional, recommended)

Render's free service sleeps when idle, and nothing syncs while it sleeps. A free scheduler can wake it:

1. In Render → Environment, add `CRON_SECRET` with a long random value (PowerShell: `[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(24))`).
2. At a free cron service (for example cron-job.org), create a job every 30 minutes:
   - URL `https://<your-service>.onrender.com/v1/cron/tick`, method **POST**
   - Header `x-cron-secret: <the same value>`

Each call wakes the server, runs due syncs, reminders and briefings, and keeps the Supabase project active. One service running continuously fits within Render's free monthly hours.

## Where things show up

- **Class Capture:** sidebar button, the `C` key, a class page's **Capture** button, or Ctrl+K.
- **Inbox:** items waiting for approval, notifications, and analyzed school email.
- **Assistant:** chat with access to your real data. Deletions it proposes wait in the Inbox.
- **Settings → AI activity:** every background job, the steps it took, errors, and **Retry**.
