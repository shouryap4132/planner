import { createHash, randomBytes } from "node:crypto";
import { IntegrationError } from "@pc/integrations";

/**
 * Gmail (and Google-hosted school mail) over the Gmail REST API with OAuth 2.0 + PKCE.
 * Read-only scope. Tokens live encrypted in external_sources and never leave the server.
 */
export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://gmail.googleapis.com/gmail/v1/users/me";

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface GoogleTokens {
  refreshToken: string;
  accessToken: string | null;
  expiresAt: number;
  account: string | null;
}

export function pkcePair() {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function authorizationUrl(cfg: GoogleConfig, state: string, challenge: string, loginHint?: string) {
  const u = new URL(AUTH_URL);
  u.search = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: "code",
    scope: GMAIL_SCOPE,
    access_type: "offline",
    prompt: "consent select_account",
    include_granted_scopes: "true",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...(loginHint ? { login_hint: loginHint } : {}),
  }).toString();
  return u.toString();
}

async function tokenRequest(body: Record<string, string>, fetchImpl: typeof fetch) {
  const res = await fetchImpl(TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body), signal: AbortSignal.timeout(20_000) });
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!res.ok || !json.access_token) {
    const reauth = json.error === "invalid_grant";
    throw new IntegrationError(json.error_description ?? json.error ?? `Google token request failed (${res.status})`, reauth ? "auth" : "provider", !reauth && res.status >= 500);
  }
  return json;
}

export async function exchangeCode(cfg: GoogleConfig, code: string, verifier: string, fetchImpl: typeof fetch = fetch): Promise<GoogleTokens> {
  const t = await tokenRequest({ code, client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: cfg.redirectUri, grant_type: "authorization_code", code_verifier: verifier }, fetchImpl);
  if (!t.refresh_token) throw new IntegrationError("Google didn't return a refresh token. Remove the app's access in your Google account and connect again.", "auth", false);
  return { refreshToken: t.refresh_token, accessToken: t.access_token!, expiresAt: Date.now() + (t.expires_in ?? 3600) * 1000, account: null };
}

/** Gmail API client for one account; refreshes the access token as needed and reports new tokens. */
export class GmailClient {
  constructor(
    private cfg: GoogleConfig,
    private tokens: GoogleTokens,
    private onTokens: (t: GoogleTokens) => Promise<void>,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  private async accessToken() {
    if (this.tokens.accessToken && this.tokens.expiresAt > Date.now() + 60_000) return this.tokens.accessToken;
    const t = await tokenRequest({ refresh_token: this.tokens.refreshToken, client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret, grant_type: "refresh_token" }, this.fetchImpl);
    this.tokens = { ...this.tokens, accessToken: t.access_token!, expiresAt: Date.now() + (t.expires_in ?? 3600) * 1000 };
    await this.onTokens(this.tokens);
    return this.tokens.accessToken!;
  }

  async get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    const url = new URL(`${API}${path}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const res = await this.fetchImpl(url, { headers: { authorization: `Bearer ${await this.accessToken()}` }, signal: AbortSignal.timeout(30_000) });
    if (res.status === 401) throw new IntegrationError("Gmail access was revoked or expired. Reconnect the account.", "auth", false);
    if (res.status === 404) throw Object.assign(new IntegrationError("Not found", "provider", false), { notFound: true });
    if (res.status === 429) throw new IntegrationError("Gmail rate limit reached", "rate_limited", true);
    if (!res.ok) throw new IntegrationError(`Gmail returned ${res.status}`, "provider", res.status >= 500);
    return (await res.json()) as T;
  }

  profile() {
    return this.get<{ emailAddress: string; historyId: string }>("/profile");
  }

  /**
   * New message ids since the cursor (history id). The first sync, or an expired cursor, falls back
   * to a bounded search of recent mail.
   */
  async newMessageIds(cursor: string | null): Promise<{ ids: string[]; nextCursor: string }> {
    const profile = await this.profile();
    if (cursor) {
      try {
        const ids: string[] = [];
        let pageToken: string | undefined;
        do {
          const h = await this.get<{ history?: { messagesAdded?: { message: { id: string; labelIds?: string[] } }[] }[]; nextPageToken?: string }>("/history", {
            startHistoryId: cursor,
            historyTypes: "messageAdded",
            ...(pageToken ? { pageToken } : {}),
          });
          for (const rec of h.history ?? []) for (const m of rec.messagesAdded ?? []) if (!m.message.labelIds?.includes("DRAFT") && !m.message.labelIds?.includes("SENT")) ids.push(m.message.id);
          pageToken = h.nextPageToken;
        } while (pageToken && ids.length < 200);
        return { ids: [...new Set(ids)], nextCursor: profile.historyId };
      } catch (e) {
        if (!(e as { notFound?: boolean }).notFound) throw e;
      }
    }
    const list = await this.get<{ messages?: { id: string }[] }>("/messages", { q: "newer_than:14d -in:sent -in:drafts -category:promotions -category:social", maxResults: "50" });
    return { ids: (list.messages ?? []).map((m) => m.id), nextCursor: profile.historyId };
  }

  async message(id: string) {
    const m = await this.get<GmailMessage>(`/messages/${id}`, { format: "full" });
    return parseMessage(m);
  }
}

interface GmailPart {
  mimeType?: string;
  body?: { data?: string; size?: number };
  parts?: GmailPart[];
  headers?: { name: string; value: string }[];
}
interface GmailMessage {
  id: string;
  threadId: string;
  internalDate?: string;
  snippet?: string;
  labelIds?: string[];
  payload?: GmailPart;
}

const decode = (data?: string) => (data ? Buffer.from(data, "base64url").toString("utf8") : "");

function findPart(p: GmailPart | undefined, mime: string): string | null {
  if (!p) return null;
  if (p.mimeType === mime && p.body?.data) return decode(p.body.data);
  for (const c of p.parts ?? []) {
    const r = findPart(c, mime);
    if (r) return r;
  }
  return null;
}

export function htmlToText(html: string) {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parseMessage(m: GmailMessage) {
  const headers = Object.fromEntries((m.payload?.headers ?? []).map((h) => [h.name.toLowerCase(), h.value]));
  const text = findPart(m.payload, "text/plain") ?? (findPart(m.payload, "text/html") ? htmlToText(findPart(m.payload, "text/html")!) : decode(m.payload?.body?.data));
  return {
    id: m.id,
    threadId: m.threadId,
    from: headers.from ?? "(unknown sender)",
    to: headers.to ?? null,
    subject: headers.subject ?? "(no subject)",
    snippet: m.snippet ?? null,
    body: text.slice(0, 50_000),
    receivedAt: m.internalDate ? new Date(Number(m.internalDate)) : new Date(headers.date ?? Date.now()),
    labels: m.labelIds ?? [],
  };
}
