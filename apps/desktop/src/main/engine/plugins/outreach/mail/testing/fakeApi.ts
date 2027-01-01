/** A fetch that answers from a list of routes and remembers what was asked. */
import type { ApiOptions, FetchLike } from "../api";

export type Call = { line: string; url: string; body: string; token: string; headers: Record<string, string> };
/** The text must appear in "METHOD /path?query"; the first match answers. */
export type Route = [string, (url: string, call: Call) => Response];

export function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

export function fakeApi(routes: Route[]) {
  const calls: Call[] = [];
  const waits: number[] = [];
  const tokens = { current: 1, refreshed: 0 };
  const fetch: FetchLike = async (url, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const { pathname, search } = new URL(url);
    const body = init?.body;
    const call: Call = {
      line: `${init?.method ?? "GET"} ${pathname}${search}`,
      url,
      body: typeof body === "string" ? body : body ? Buffer.from(body as Uint8Array).toString("utf8") : "",
      token: (headers.authorization ?? "").replace("Bearer ", ""),
      headers,
    };
    calls.push(call);
    const route = routes.find(([part]) => call.line.includes(part));
    if (!route) throw new Error(`Unexpected request: ${call.line}`);
    return route[1](url, call);
  };
  const options: ApiOptions = {
    fetch,
    tokens: {
      async accessToken(force) {
        if (force) {
          tokens.refreshed++;
          tokens.current++;
        }
        return `token-${tokens.current}`;
      },
    },
    sleep: async (ms) => void waits.push(ms),
  };
  return { fetch, options, calls, waits, tokens };
}
