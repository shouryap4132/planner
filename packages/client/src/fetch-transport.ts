import type { Transport } from "./index.ts";

/**
 * fetch-based transport. `credentials` controls cookie use (web) and `getHeaders` lets the
 * desktop main process attach its bearer token. Network failures surface as status 0.
 */
export function createFetchTransport(opts: {
  baseUrl?: string;
  credentials?: RequestCredentials;
  clientId: string;
  getHeaders?: () => Record<string, string> | Promise<Record<string, string>>;
  fetch?: typeof fetch;
}): Transport {
  const f = opts.fetch ?? fetch;
  return {
    async request(method, path, body) {
      const headers: Record<string, string> = { "x-pc-client-id": opts.clientId, ...(await opts.getHeaders?.()) };
      if (body !== undefined) headers["content-type"] = "application/json";
      let res: Response;
      try {
        res = await f(`${opts.baseUrl ?? ""}${path}`, {
          method,
          headers,
          credentials: opts.credentials,
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch {
        return { status: 0, body: null };
      }
      const text = await res.text();
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = { error: "bad_response", message: text.slice(0, 200) };
      }
      return { status: res.status, body: parsed };
    },
  };
}
