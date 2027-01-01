/** Sign in with Microsoft using a short code the owner types on microsoft.com/devicelogin. */
import { setTimeout as delay } from "node:timers/promises";
import { UserError } from "../../../knowledge";
import type { FetchLike, TokenSource } from "./api";
import { createTokenSource, postForm, toTokenSet, type TokenResponse, type TokenSet } from "./oauth";

const AUTHORITY = "https://login.microsoftonline.com/common/oauth2/v2.0";
const MAIL_SCOPES = ["offline_access", "User.Read", "Mail.ReadWrite", "Mail.Send"];
const CALENDAR_SCOPE = "Calendars.ReadWrite";
const CANCELLED = "Microsoft sign-in was cancelled.";
const TOO_LONG = "The Microsoft code expired. Start again.";

export type MicrosoftClient = { clientId: string };

export type MicrosoftSignInDeps = {
  client: () => MicrosoftClient | null;
  fetch: FetchLike;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<unknown>;
};

export type DeviceSignIn = {
  userCode: string;
  verificationUri: string;
  /** Resolves once the owner has allowed access. */
  done: Promise<TokenSet>;
};

type DeviceCode = {
  device_code?: string;
  user_code?: string;
  verification_uri?: string;
  expires_in?: number;
  interval?: number;
};

/** Microsoft may answer with full addresses and other letter case, and never lists `offline_access`. */
function checkGranted(asked: string, tokens: TokenSet): TokenSet {
  const short = (scope: string) => scope.toLowerCase().replace("https://graph.microsoft.com/", "");
  const granted = tokens.scope.split(" ").map(short);
  const missing = asked.split(" ").filter((s) => s !== "offline_access" && !granted.includes(short(s)));
  if (tokens.scope && missing.length) {
    throw new UserError("Some permissions were not allowed. Sign in again and allow all of them.");
  }
  return tokens;
}

export class MicrosoftSignIn {
  constructor(private readonly deps: MicrosoftSignInDeps) {}

  available(): boolean {
    return !!this.deps.client()?.clientId;
  }

  private requireClient(): MicrosoftClient {
    if (!this.available()) throw new UserError("Sign in with Microsoft isn't set up in this copy of GrowMos yet.");
    return this.deps.client()!;
  }

  async start(options: { calendar?: boolean; signal?: AbortSignal } = {}): Promise<DeviceSignIn> {
    const { clientId } = this.requireClient();
    if (options.signal?.aborted) throw new UserError(CANCELLED);
    const scope = [...MAIL_SCOPES, ...(options.calendar ? [CALENDAR_SCOPE] : [])].join(" ");
    const { status, data } = await postForm<DeviceCode>(
      this.deps.fetch,
      "Microsoft",
      `${AUTHORITY}/devicecode`,
      { client_id: clientId, scope },
      options.signal,
    );
    if (status !== 200 || !data.device_code || !data.user_code || !data.verification_uri) {
      throw new UserError("Couldn't start the Microsoft sign-in. Try again.");
    }
    const done = this.wait(clientId, data, options.signal).then((tokens) => checkGranted(scope, tokens));
    // The caller may look at `done` later.
    done.catch(() => {});
    return { userCode: data.user_code, verificationUri: data.verification_uri, done };
  }

  private async wait(clientId: string, code: DeviceCode, signal?: AbortSignal): Promise<TokenSet> {
    const sleep = this.deps.sleep ?? ((ms, s) => delay(ms, undefined, { signal: s }));
    const deadline = Date.now() + (code.expires_in ?? 900) * 1000;
    let interval = (code.interval ?? 5) * 1000;
    while (Date.now() < deadline) {
      await sleep(interval, signal).catch(() => {});
      if (signal?.aborted) throw new UserError(CANCELLED);
      let answer: { status: number; data: TokenResponse };
      try {
        answer = await postForm<TokenResponse>(
          this.deps.fetch,
          "Microsoft",
          `${AUTHORITY}/token`,
          {
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
            client_id: clientId,
            device_code: code.device_code!,
          },
          signal,
        );
      } catch {
        continue; // a short network problem: keep waiting until the code expires
      }
      if (signal?.aborted) throw new UserError(CANCELLED);
      const { data } = answer;
      const tokens = toTokenSet(data);
      if (tokens) return tokens;
      if (data.error === "authorization_pending") continue;
      if (data.error === "slow_down") {
        interval += 5000;
        continue;
      }
      if (data.error === "authorization_declined") throw new UserError(CANCELLED);
      if (data.error === "expired_token") break;
      throw new UserError("Microsoft didn't complete the sign-in. Try again.");
    }
    throw new UserError(TOO_LONG);
  }

  /** For a stored account. `save` must store the new set: Microsoft replaces the refresh token. */
  tokenSource(tokens: TokenSet, save: (tokens: TokenSet) => void | Promise<void>): TokenSource {
    return createTokenSource(
      "Microsoft",
      tokens,
      async (current) =>
        postForm<TokenResponse>(this.deps.fetch, "Microsoft", `${AUTHORITY}/token`, {
          grant_type: "refresh_token",
          refresh_token: current.refreshToken,
          client_id: this.requireClient().clientId,
          ...(current.scope ? { scope: `${current.scope} offline_access` } : {}),
        }),
      save,
    );
  }
}
