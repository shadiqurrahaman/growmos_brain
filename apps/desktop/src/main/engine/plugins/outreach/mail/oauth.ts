/** What both sign-ins share. Tokens are handed to the caller to store; nothing here writes or logs them. */
import { UserError } from "../../../knowledge";
import type { FetchLike, TokenSource } from "./api";
import { LoginError } from "./errors";

export type TokenSet = {
  accessToken: string;
  refreshToken: string;
  /** Milliseconds since 1970. */
  expiresAt: number;
  /** The permissions really granted, space separated. */
  scope: string;
};

export type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
};

export async function postForm<T>(
  fetch: FetchLike,
  service: string,
  url: string,
  params: Record<string, string>,
  signal?: AbortSignal,
): Promise<{ status: number; data: T }> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]),
    });
    return { status: response.status, data: (await response.json()) as T };
  } catch {
    throw new UserError(`Couldn't reach ${service}. Check your internet connection.`);
  }
}

export function toTokenSet(data: TokenResponse, previous?: TokenSet): TokenSet | null {
  const refreshToken = data.refresh_token ?? previous?.refreshToken;
  if (!data.access_token || !refreshToken) return null;
  return {
    accessToken: data.access_token,
    refreshToken,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    scope: data.scope ?? previous?.scope ?? "",
  };
}

/**
 * Keeps one account's token fresh. `save` is called with every new set and must store it
 * (Microsoft replaces the refresh token too).
 */
export function createTokenSource(
  service: string,
  initial: TokenSet,
  refresh: (current: TokenSet) => Promise<{ status: number; data: TokenResponse }>,
  save: (tokens: TokenSet) => void | Promise<void>,
): TokenSource {
  let tokens = initial;
  let running: Promise<string> | null = null;

  const renew = async (): Promise<string> => {
    const { status, data } = await refresh(tokens);
    const next = status === 200 ? toTokenSet(data, tokens) : null;
    if (!next) {
      if (status === 429 || status >= 500) throw new UserError(`${service} is having problems right now. Try again later.`);
      throw new LoginError(`${service} sign-in expired. Reconnect this account.`);
    }
    tokens = next;
    await save(next);
    return next.accessToken;
  };

  return {
    accessToken(forceRefresh = false) {
      if (!forceRefresh && Date.now() < tokens.expiresAt - 60_000) return Promise.resolve(tokens.accessToken);
      running ??= renew().finally(() => (running = null));
      return running;
    },
  };
}
