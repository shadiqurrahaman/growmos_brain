/** Calls to Google and Microsoft over plain fetch, with the sign-in token added. */
import { ApiError, neverConnected } from "./errors";

/** Electron's `net.fetch` in the app, a stub in tests. */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export type TokenSource = {
  /** A token that is still valid; `forceRefresh` after the server refused the last one. */
  accessToken(forceRefresh?: boolean): Promise<string>;
};

export type ApiOptions = {
  fetch: FetchLike;
  tokens: TokenSource;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
};

export type ApiRequest = { method?: string; headers?: Record<string, string>; body?: string | Uint8Array };

const MAX_WAIT_MS = 30_000;

export class Api {
  constructor(private readonly options: ApiOptions) {}

  private async attempt(url: string, request: ApiRequest, token: string | null): Promise<Response> {
    try {
      return await this.options.fetch(url, {
        method: request.method ?? "GET",
        headers: { ...request.headers, ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: request.body as RequestInit["body"],
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 60_000),
      });
    } catch (error) {
      throw new ApiError(null, neverConnected(error));
    }
  }

  /** Exactly one request, never repeated. For anything that sends. */
  async once(url: string, request: ApiRequest): Promise<Response> {
    const response = await this.attempt(url, request, await this.options.tokens.accessToken());
    if (!response.ok) throw new ApiError(response.status);
    return response;
  }

  /**
   * One new token after a 401. Reads are also retried twice when the server is busy (429, 5xx).
   * Not for sending.
   */
  async call(url: string, request: ApiRequest = {}): Promise<Response> {
    const sleep = this.options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const isRead = (request.method ?? "GET") === "GET";
    let token = await this.options.tokens.accessToken();
    let refreshed = false;
    let retries = 0;
    for (;;) {
      const response = await this.attempt(url, request, token);
      if (response.ok) return response;
      if (response.status === 401 && !refreshed) {
        refreshed = true;
        token = await this.options.tokens.accessToken(true);
        continue;
      }
      if (isRead && (response.status === 429 || response.status >= 500) && retries < 2) {
        retries++;
        const asked = Number(response.headers.get("retry-after")) * 1000;
        const wait = asked > 0 ? asked : retries * 1000;
        if (wait <= MAX_WAIT_MS) {
          await sleep(wait);
          continue;
        }
      }
      throw new ApiError(response.status);
    }
  }

  async json<T>(url: string, request?: ApiRequest): Promise<T> {
    const response = await this.call(url, request);
    try {
      return (await response.json()) as T;
    } catch {
      throw new ApiError(response.status);
    }
  }
}
