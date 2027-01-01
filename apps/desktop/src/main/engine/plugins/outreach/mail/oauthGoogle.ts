/** Sign in with Google: the system browser, PKCE, and a one-time page on this PC to receive the answer. */
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { UserError } from "../../../knowledge";
import type { FetchLike, TokenSource } from "./api";
import { createTokenSource, postForm, toTokenSet, type TokenResponse, type TokenSet } from "./oauth";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const MAIL_SCOPES = ["https://www.googleapis.com/auth/gmail.send", "https://www.googleapis.com/auth/gmail.readonly"];
const CALENDAR_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.freebusy",
];
const CANCELLED = "Google sign-in was cancelled.";

/** A "Desktop app" client from Google Cloud. Google treats its secret as not secret, but requires it. */
export type GoogleClient = { clientId: string; clientSecret: string };

export type GoogleSignInDeps = {
  client: () => GoogleClient | null;
  fetch: FetchLike;
  /** `shell.openExternal` in the app. */
  openBrowser: (url: string) => Promise<unknown>;
};

export class GoogleSignIn {
  constructor(private readonly deps: GoogleSignInDeps) {}

  available(): boolean {
    const client = this.deps.client();
    return !!client?.clientId && !!client.clientSecret;
  }

  private requireClient(): GoogleClient {
    if (!this.available()) throw new UserError("Sign in with Google isn't set up in this copy of GrowMos yet.");
    return this.deps.client()!;
  }

  async signIn(options: { calendar?: boolean; loginHint?: string; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<TokenSet> {
    const client = this.requireClient();
    if (options.signal?.aborted) throw new UserError(CANCELLED);
    const scopes = [...MAIL_SCOPES, ...(options.calendar ? CALENDAR_SCOPES : [])];
    const state = randomBytes(24).toString("base64url");
    const verifier = randomBytes(48).toString("base64url");
    const server = createServer();
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", () => reject(new UserError("Couldn't start the Google sign-in on this PC.")));
        server.listen(0, "127.0.0.1", resolve);
      });
      const address = server.address() as { port: number };
      const redirectUri = `http://127.0.0.1:${address.port}`;
      const url = `${AUTH_URL}?${new URLSearchParams({
        client_id: client.clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: scopes.join(" "),
        state,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        access_type: "offline",
        prompt: "consent",
        // Google's page starts on this account (Reconnect).
        ...(options.loginHint ? { login_hint: options.loginHint } : {}),
      })}`;

      const answer = this.waitForCode(server, state, options);
      answer.catch(() => {});
      await Promise.resolve(this.deps.openBrowser(url)).catch(() => {
        throw new UserError("Couldn't open the browser.");
      });
      const code = await answer;

      const { status, data } = await postForm<TokenResponse>(
        this.deps.fetch,
        "Google",
        TOKEN_URL,
        {
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          redirect_uri: redirectUri,
          client_id: client.clientId,
          client_secret: client.clientSecret,
        },
        options.signal,
      );
      const tokens = status === 200 ? toTokenSet(data) : null;
      if (!tokens) throw new UserError("Google didn't complete the sign-in. Try again.");
      const granted = tokens.scope.split(" ");
      if (tokens.scope && !scopes.every((s) => granted.includes(s))) {
        throw new UserError("Some permissions were not allowed. Sign in again and allow all of them.");
      }
      return tokens;
    } finally {
      // Stops listening now; the page still being sent gets a moment to arrive ("connection: close").
      server.close();
      setTimeout(() => server.closeAllConnections(), 2000).unref();
    }
  }

  /** Waits for the browser. A request without our state is turned away and changes nothing. */
  private waitForCode(server: Server, state: string, options: { signal?: AbortSignal; timeoutMs?: number }) {
    return new Promise<string>((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", cancel);
      };
      const fail = (message: string) => {
        stop();
        reject(new UserError(message));
      };
      const cancel = () => fail(CANCELLED);
      const timer = setTimeout(
        () => fail("Google sign-in took too long. Try again."),
        options.timeoutMs ?? 5 * 60_000,
      );
      options.signal?.addEventListener("abort", cancel);
      server.on("request", (request, response) => {
        const query = new URL(request.url ?? "/", "http://127.0.0.1").searchParams;
        const code = query.get("code");
        const ours = query.get("state") === state && (code || query.has("error"));
        response.writeHead(ours ? 200 : 400, { "content-type": "text/plain; charset=utf-8", connection: "close" });
        if (!ours) return void response.end("Not found.");
        // Not waiting for the page to be delivered: a browser that drops the connection must not lose the code.
        response.end(code ? "Signed in. You can close this window and go back to GrowMos." : CANCELLED);
        if (!code) return fail(CANCELLED);
        stop();
        resolve(code);
      });
    });
  }

  /** For a stored account. `save` must store the new set. */
  tokenSource(tokens: TokenSet, save: (tokens: TokenSet) => void | Promise<void>): TokenSource {
    return createTokenSource(
      "Google",
      tokens,
      async (current) => {
        const client = this.requireClient();
        return postForm<TokenResponse>(this.deps.fetch, "Google", TOKEN_URL, {
          grant_type: "refresh_token",
          refresh_token: current.refreshToken,
          client_id: client.clientId,
          client_secret: client.clientSecret,
        });
      },
      save,
    );
  }
}
