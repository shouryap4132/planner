import { createHash, randomBytes } from "node:crypto";
import { and, eq, lt } from "drizzle-orm";
import { emails, externalSources, oauthStates, syncRuns } from "@pc/database";
import { IntegrationError } from "@pc/integrations";
import type { ConnectionDTO, SourceKind } from "@pc/shared-types";
import type { AiEngine } from "../ai/engine.ts";
import { notify } from "../ai/notify.ts";
import { loadUserSettings } from "../ai/automation.ts";
import { authorizationUrl, exchangeCode, GmailClient, pkcePair, type GoogleConfig, type GoogleTokens } from "./gmail.ts";
import { assertSafeFeedUrl, fetchIcs, icsToFeedItems } from "./ics.ts";

export const GOOGLE_KINDS = ["gmail_main", "gmail_school", "palomar_email"] as const satisfies readonly SourceKind[];
type Source = typeof externalSources.$inferSelect;

export const connectionToDTO = (s: Source): ConnectionDTO => ({
  id: s.id,
  kind: s.kind as SourceKind,
  label: s.label,
  status: s.status as ConnectionDTO["status"],
  account: ((s.settings ?? {}) as { account?: string }).account ?? null,
  lastSyncedAt: s.lastSyncedAt?.toISOString() ?? null,
  lastError: s.lastError,
});

export function googleConfig(engine: AiEngine): GoogleConfig | null {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret } = engine.env;
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, redirectUri: `${engine.env.publicUrl}/v1/integrations/google/callback` };
}

// ── Canvas ICS ──────────────────────────────────────────────────────────────

export async function connectCanvasIcs(engine: AiEngine, userId: string, url: string, label?: string) {
  const safe = await assertSafeFeedUrl(url);
  const text = await fetchIcs(safe.toString(), engine.fetch); // proves the link works before saving it
  const host = safe.hostname;
  const [row] = await engine.db
    .insert(externalSources)
    .values({
      userId,
      kind: "canvas_ics",
      label: label?.trim() || `Canvas (${host})`,
      status: "connected",
      trusted: true,
      encryptedCredentials: engine.secrets.seal({ url: safe.toString() }),
      // Only a fingerprint of the private URL is kept in clear, to detect re-adding the same feed.
      settings: { host, fingerprint: createHash("sha256").update(safe.toString()).digest("hex").slice(0, 16), events: (text.match(/BEGIN:VEVENT/g) ?? []).length },
    })
    .returning();
  await engine.enqueue(userId, "sync_source", `sync:${row!.id}:${Date.now()}`, { sourceId: row!.id });
  return row!;
}

// ── Google (Gmail / Google-hosted school mail) ──────────────────────────────

export async function startGoogleConnect(engine: AiEngine, userId: string, kind: (typeof GOOGLE_KINDS)[number], loginHint?: string) {
  const cfg = googleConfig(engine);
  if (!cfg) throw new IntegrationError("Google sign-in isn't configured on the server (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).", "invalid_config", false);
  await engine.db.delete(oauthStates).where(lt(oauthStates.expiresAt, new Date()));
  const state = randomBytes(24).toString("base64url");
  const { verifier, challenge } = pkcePair();
  await engine.db.insert(oauthStates).values({ state, userId, provider: "google", sourceKind: kind, codeVerifier: verifier, expiresAt: new Date(Date.now() + 10 * 60_000) });
  return authorizationUrl(cfg, state, challenge, loginHint);
}

/** OAuth redirect target. The one-time state binds the result to the user who started the flow. */
export async function finishGoogleConnect(engine: AiEngine, state: string, code: string) {
  const cfg = googleConfig(engine);
  if (!cfg) throw new IntegrationError("Google sign-in isn't configured", "invalid_config", false);
  const [row] = await engine.db.delete(oauthStates).where(eq(oauthStates.state, state)).returning();
  if (!row || row.expiresAt < new Date()) throw new IntegrationError("This sign-in link expired. Start again from Settings.", "auth", false);
  const tokens = await exchangeCode(cfg, code, row.codeVerifier, engine.fetch);
  const client = new GmailClient(cfg, tokens, async () => {}, engine.fetch);
  const profile = await client.profile();
  tokens.account = profile.emailAddress;
  const kind = row.sourceKind as SourceKind;
  const labels: Record<string, string> = { gmail_main: "Personal Gmail", gmail_school: "School Gmail", palomar_email: "Palomar email" };
  // Re-connecting the same account replaces its tokens instead of adding a duplicate source.
  const existing = (await engine.db.select().from(externalSources).where(and(eq(externalSources.userId, row.userId), eq(externalSources.kind, kind)))).find(
    (s) => (s.settings as { account?: string }).account === profile.emailAddress,
  );
  const values = { status: "connected", encryptedCredentials: engine.secrets.seal(tokens), lastError: null, settings: { account: profile.emailAddress }, updatedAt: new Date() };
  const [src] = existing
    ? await engine.db.update(externalSources).set(values).where(eq(externalSources.id, existing.id)).returning()
    : await engine.db.insert(externalSources).values({ userId: row.userId, kind, label: labels[kind] ?? kind, trusted: true, ...values }).returning();
  await engine.enqueue(row.userId, "sync_source", `sync:${src!.id}:${Date.now()}`, { sourceId: src!.id });
  return { account: profile.emailAddress, kind };
}

// ── Sync ────────────────────────────────────────────────────────────────────

/** Fetches new items from a source and enqueues each for the AI pipeline (idempotent per item). */
export async function syncSource(engine: AiEngine, sourceId: string, trigger: "manual" | "scheduled" = "scheduled") {
  const [src] = await engine.db.select().from(externalSources).where(eq(externalSources.id, sourceId));
  if (!src || src.status === "disconnected") return { skipped: true };
  const [run] = await engine.db.insert(syncRuns).values({ userId: src.userId, sourceId, trigger, status: "running" }).returning();
  try {
    const stats = src.kind === "canvas_ics" ? await syncIcs(engine, src) : await syncGmail(engine, src);
    await engine.db.update(externalSources).set({ status: "connected", lastSyncedAt: new Date(), lastError: null, updatedAt: new Date() }).where(eq(externalSources.id, sourceId));
    await engine.db.update(syncRuns).set({ status: "succeeded", stats, finishedAt: new Date() }).where(eq(syncRuns.id, run!.id));
    return stats;
  } catch (e) {
    const err = e instanceof IntegrationError ? e : new IntegrationError((e as Error).message, "network", true);
    await engine.db
      .update(externalSources)
      .set({ status: err.code === "auth" ? "reauth_required" : "error", lastError: err.message, updatedAt: new Date() })
      .where(eq(externalSources.id, sourceId));
    await engine.db.update(syncRuns).set({ status: "failed", error: err.message, finishedAt: new Date() }).where(eq(syncRuns.id, run!.id));
    await notify(engine.db, src.userId, { kind: "sync_error", title: `${src.label}: sync problem`, body: err.message, link: "/settings#connections", groupKey: `sync_error:${src.id}` });
    if (err.retryable) throw err;
    return { error: err.message };
  }
}

async function syncIcs(engine: AiEngine, src: Source) {
  const { url } = engine.secrets.open<{ url: string }>(src.encryptedCredentials!);
  const { tz } = await loadUserSettings(engine.db, src.userId);
  const now = engine.now();
  const items = icsToFeedItems(await fetchIcs(url, engine.fetch), tz, { from: new Date(now.getTime() - 14 * 86_400_000), to: new Date(now.getTime() + 200 * 86_400_000) });
  let queued = 0;
  for (const f of items) {
    // The key includes the item's content, so an unchanged item is never reprocessed but an edited one is.
    const version = createHash("sha256").update(`${f.title}|${f.startsAt}|${f.endsAt}|${f.courseName}`).digest("hex").slice(0, 12);
    const { created } = await engine.enqueue(src.userId, "process_item", `ics:${src.id}:${f.uid}:${version}`, {
      sourceKind: "canvas_ics",
      sourceId: src.id,
      externalId: f.uid,
      kind: "feed",
      feed: f,
    });
    if (created) queued++;
  }
  return { items: items.length, queued };
}

async function syncGmail(engine: AiEngine, src: Source) {
  const cfg = googleConfig(engine);
  if (!cfg) throw new IntegrationError("Google sign-in isn't configured", "invalid_config", false);
  const tokens = engine.secrets.open<GoogleTokens>(src.encryptedCredentials!);
  const client = new GmailClient(cfg, tokens, async (t) => {
    await engine.db.update(externalSources).set({ encryptedCredentials: engine.secrets.seal(t) }).where(eq(externalSources.id, src.id));
  }, engine.fetch);
  const { ids, nextCursor } = await client.newMessageIds(src.syncCursor);
  let stored = 0;
  for (const id of ids.slice(0, 100)) {
    const [seen] = await engine.db.select({ id: emails.id }).from(emails).where(and(eq(emails.sourceId, src.id), eq(emails.externalId, id)));
    if (seen) continue;
    const m = await client.message(id);
    if (m.labels.includes("SPAM") || m.labels.includes("TRASH")) continue;
    const [row] = await engine.db
      .insert(emails)
      .values({ userId: src.userId, sourceId: src.id, externalId: m.id, threadId: m.threadId, fromAddress: m.from.slice(0, 500), toAddress: m.to?.slice(0, 1000) ?? null, subject: m.subject.slice(0, 500), snippet: m.snippet, body: m.body, receivedAt: m.receivedAt })
      .onConflictDoNothing()
      .returning();
    if (!row) continue;
    stored++;
    await engine.enqueue(src.userId, "process_item", `email:${src.id}:${m.id}`, {
      sourceKind: src.kind,
      sourceId: src.id,
      externalId: `gmail:${m.id}`,
      kind: "email",
      emailId: row.id,
      subject: m.subject,
      from: m.from,
      sentAt: m.receivedAt.toISOString(),
    });
  }
  await engine.db.update(externalSources).set({ syncCursor: nextCursor }).where(eq(externalSources.id, src.id));
  return { found: ids.length, stored };
}
