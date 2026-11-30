import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { IntegrationError } from "@pc/integrations";
import type { FeedItem } from "../ai/pipeline.ts";
import { zonedToUtc } from "../ai/time.ts";

/** Minimal RFC 5545 reader for Canvas calendar feeds (VEVENT with UID, SUMMARY, DTSTART/DTEND, DESCRIPTION, URL). */
export function parseIcs(text: string): { uid: string; summary: string; start: { date: string; time: string | null; utc: boolean; tzid: string | null }; end: { date: string; time: string | null; utc: boolean; tzid: string | null } | null; description: string | null; url: string | null; lastModified: string | null }[] {
  // Unfold continuation lines (CRLF followed by a space or tab).
  const lines = text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  const events: ReturnType<typeof parseIcs> = [];
  let cur: Record<string, { value: string; params: Record<string, string> }> | null = null;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") cur = {};
    else if (line === "END:VEVENT" && cur) {
      const uid = cur.UID?.value;
      const start = cur.DTSTART && parseDate(cur.DTSTART);
      if (uid && start) {
        events.push({
          uid,
          summary: unescape(cur.SUMMARY?.value ?? "(untitled)"),
          start,
          end: cur.DTEND ? parseDate(cur.DTEND) : null,
          description: cur.DESCRIPTION ? unescape(cur.DESCRIPTION.value) : null,
          url: cur.URL?.value ?? null,
          lastModified: cur["LAST-MODIFIED"]?.value ?? null,
        });
      }
      cur = null;
    } else if (cur) {
      const colon = line.indexOf(":");
      if (colon < 0) continue;
      const [name, ...paramParts] = line.slice(0, colon).split(";");
      const params = Object.fromEntries(paramParts.map((p) => p.split("=") as [string, string]));
      cur[name!.toUpperCase()] = { value: line.slice(colon + 1), params };
    }
  }
  return events;
}

const unescape = (s: string) => s.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1").trim();

function parseDate(f: { value: string; params: Record<string, string> }) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(f.value.trim());
  if (!m) return null;
  return {
    date: `${m[1]}-${m[2]}-${m[3]}`,
    time: m[4] ? `${m[4]}:${m[5]}` : null,
    utc: !!m[7],
    tzid: f.params.TZID ?? null,
  };
}

function toInstant(d: { date: string; time: string | null; utc: boolean; tzid: string | null }, fallbackTz: string) {
  if (!d.time) return zonedToUtc(d.date, "00:00", fallbackTz);
  if (d.utc) return new Date(`${d.date}T${d.time}:00Z`);
  return zonedToUtc(d.date, d.time, d.tzid ?? fallbackTz);
}

/**
 * Canvas puts the course in brackets ("Worksheet 3 [Chemistry P2]") and marks assignments with
 * UIDs like "event-assignment-123"; other UIDs are calendar events.
 */
export function icsToFeedItems(text: string, tz: string, window: { from: Date; to: Date }): FeedItem[] {
  return parseIcs(text)
    .map((e): FeedItem => {
      const course = /\[([^\]]+)\]\s*$/.exec(e.summary)?.[1]?.trim() ?? null;
      const title = course ? e.summary.replace(/\s*\[[^\]]+\]\s*$/, "").trim() : e.summary;
      const startsAt = toInstant(e.start, tz);
      return {
        uid: e.uid,
        kind: /assignment/i.test(e.uid) ? "assignment" : "event",
        title: title || e.summary,
        courseName: course,
        startsAt: startsAt.toISOString(),
        endsAt: e.end ? toInstant(e.end, tz).toISOString() : null,
        allDay: !e.start.time,
        description: e.description,
        url: e.url,
      };
    })
    .filter((f) => {
      const t = new Date(f.startsAt).getTime();
      return t >= window.from.getTime() && t <= window.to.getTime();
    });
}

function isPrivateAddress(ip: string) {
  if (ip.includes(":")) {
    const v6 = ip.toLowerCase();
    return v6 === "::1" || v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe80") || v6.startsWith("::ffff:127.") || v6 === "::";
  }
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** Validates a user-supplied feed URL: https only, and never an internal address (SSRF guard). */
export async function assertSafeFeedUrl(raw: string) {
  let url: URL;
  try {
    url = new URL(raw.trim().replace(/^webcal:/i, "https:"));
  } catch {
    throw new IntegrationError("That doesn't look like a URL.", "invalid_config", false);
  }
  if (url.protocol !== "https:") throw new IntegrationError("The feed URL must start with https:// (or webcal://).", "invalid_config", false);
  const host = url.hostname;
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new IntegrationError(`Couldn't find the host "${host}".`, "invalid_config", false);
  if (addrs.some((a) => isPrivateAddress(a.address))) throw new IntegrationError("That address isn't allowed.", "invalid_config", false);
  return url;
}

export async function fetchIcs(rawUrl: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const url = await assertSafeFeedUrl(rawUrl);
  let res: Response;
  try {
    res = await fetchImpl(url, { redirect: "error", signal: AbortSignal.timeout(20_000), headers: { accept: "text/calendar" } });
  } catch (e) {
    throw new IntegrationError(`Couldn't download the feed: ${(e as Error).message}`, "network", true);
  }
  if (res.status === 401 || res.status === 403 || res.status === 404) throw new IntegrationError(`The feed returned ${res.status}. The link may have been reset in Canvas.`, "auth", false);
  if (!res.ok) throw new IntegrationError(`The feed returned ${res.status}.`, "provider", res.status >= 500);
  const text = await res.text();
  if (text.length > 5_000_000) throw new IntegrationError("The feed is too large.", "provider", false);
  if (!text.includes("BEGIN:VCALENDAR")) throw new IntegrationError("That URL didn't return a calendar feed.", "invalid_config", false);
  return text;
}
