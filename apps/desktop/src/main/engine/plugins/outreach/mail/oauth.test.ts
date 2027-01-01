import { createHash } from "node:crypto";
import { ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";
import type { TokenSet } from "./oauth";
import { GoogleSignIn } from "./oauthGoogle";
import { MicrosoftSignIn } from "./oauthMicrosoft";
import { fakeApi, json, type Route } from "./testing/fakeApi";

const SECRET = "client-secret-value";
const SCOPES = "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly";
const issued = { access_token: "access-secret", refresh_token: "refresh-secret", expires_in: 3600, scope: SCOPES };
const failure = async (work: Promise<unknown>): Promise<Error> => work.then(() => expect.fail("should fail"), (e) => e);
const form = (body: string) => Object.fromEntries(new URLSearchParams(body));

/** `browser` plays the part of the owner: it gets the Google address and may call back. */
function google(browser: (url: URL, redirect: string) => unknown, routes: Route[] = [["/token", () => json(issued)]]) {
  const api = fakeApi(routes);
  const opened: URL[] = [];
  const signIn = new GoogleSignIn({
    client: () => ({ clientId: "id-1", clientSecret: SECRET }),
    fetch: api.fetch,
    openBrowser: async (address) => {
      const url = new URL(address);
      opened.push(url);
      void browser(url, url.searchParams.get("redirect_uri")!);
    },
  });
  return { signIn, opened, calls: api.calls };
}

const answer = (url: URL, redirect: string, query = "code=the-code") =>
  fetch(`${redirect}/?${query}&state=${url.searchParams.get("state")}`);

describe("Google sign-in", () => {
  it("uses PKCE, a loopback address and only the mail permissions", async () => {
    const { signIn, opened, calls } = google((url, redirect) => answer(url, redirect));
    const tokens = await signIn.signIn();
    expect(tokens).toMatchObject({ accessToken: "access-secret", refreshToken: "refresh-secret" });
    const url = opened[0]!;
    expect(url.searchParams.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(url.searchParams.get("scope")).toBe(SCOPES);
    const sent = form(calls[0]!.body);
    expect(createHash("sha256").update(sent.code_verifier!).digest("base64url")).toBe(url.searchParams.get("code_challenge"));
    expect(url.toString()).not.toContain(SECRET);
    await expect(fetch(url.searchParams.get("redirect_uri")!)).rejects.toThrow();
  });

  it("asks for the calendar only when booking is on", async () => {
    const all = `${SCOPES} https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.freebusy`;
    const { signIn, opened } = google((url, redirect) => answer(url, redirect), [["/token", () => json({ ...issued, scope: all })]]);
    await signIn.signIn({ calendar: true });
    expect(opened[0]!.searchParams.get("scope")).toContain("calendar.freebusy");
  });

  it("keeps the code when the browser drops the connection before the page arrives", async () => {
    const end = vi.spyOn(ServerResponse.prototype, "end").mockImplementation(function (this: ServerResponse) {
      this.socket?.destroy();
      return this;
    });
    const { signIn } = google((url, redirect) => answer(url, redirect).catch(() => {}));
    await expect(signIn.signIn({ timeoutMs: 1000 })).resolves.toMatchObject({ accessToken: "access-secret" });
    expect(end).toHaveBeenCalled();
    end.mockRestore();
  });

  it("turns away an answer with the wrong state", async () => {
    let status = 0;
    const { signIn, calls } = google(async (_, redirect) => {
      status = (await fetch(`${redirect}/?code=stolen&state=wrong`)).status;
    });
    expect((await failure(signIn.signIn({ timeoutMs: 300 }))).message).toMatch(/too long/);
    expect(status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("can be cancelled, times out, and handles a refusal", async () => {
    const cancel = new AbortController();
    const waiting = google(() => cancel.abort());
    expect((await failure(waiting.signIn.signIn({ signal: cancel.signal }))).message).toMatch(/cancelled/);
    expect((await failure(google(() => {}).signIn.signIn({ timeoutMs: 20 }))).message).toMatch(/too long/);
    const refused = google((url, redirect) => answer(url, redirect, "error=access_denied"));
    expect((await failure(refused.signIn.signIn())).message).toMatch(/cancelled/);
  });

  it("notices a permission the owner did not allow", async () => {
    const partial = { ...issued, scope: "https://www.googleapis.com/auth/gmail.send" };
    const { signIn } = google((url, redirect) => answer(url, redirect), [["/token", () => json(partial)]]);
    expect((await failure(signIn.signIn())).message).toMatch(/permissions/);
  });

  it("keeps secrets out of errors and logs", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));
    const { signIn } = google(
      (url, redirect) => answer(url, redirect),
      [["/token", () => json({ error: "invalid_grant", error_description: `bad the-code ${SECRET}` }, 400)]],
    );
    const error = await failure(signIn.signIn());
    const stored: TokenSet = { accessToken: "access-secret", refreshToken: "refresh-secret", expiresAt: 0, scope: "" };
    const expired = await failure(signIn.tokenSource(stored, () => {}).accessToken());
    expect(expired.message).toBe("Google sign-in expired. Reconnect this account.");
    for (const e of [error, expired]) expect(`${e.message} ${e.stack}`).not.toMatch(/the-code|secret-value|-secret/);
    expect(logs.flatMap((l) => l.mock.calls)).toEqual([]);
  });

  it("renews a token once for callers at the same time, and hands the new one over to be stored", async () => {
    const { signIn, calls } = google(() => {}, [["/token", () => json({ access_token: "new", expires_in: 3600 })]]);
    const save = vi.fn();
    const source = signIn.tokenSource({ accessToken: "old", refreshToken: "r", expiresAt: 0, scope: "s" }, save);
    await expect(Promise.all([source.accessToken(), source.accessToken()])).resolves.toEqual(["new", "new"]);
    await expect(source.accessToken()).resolves.toBe("new");
    expect(calls).toHaveLength(1);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ accessToken: "new", refreshToken: "r", scope: "s" }));
  });

  it("is unavailable without a client id", async () => {
    const signIn = new GoogleSignIn({ client: () => null, fetch, openBrowser: async () => {} });
    expect(signIn.available()).toBe(false);
    expect((await failure(signIn.signIn())).message).toMatch(/isn't set up/);
  });
});

const MS = "openid profile https://graph.microsoft.com/Mail.ReadWrite mail.send User.Read";
const msIssued = { ...issued, scope: MS };

function microsoft(answers: Array<() => Response>) {
  const api = fakeApi([
    [
      "/devicecode",
      () => json({ device_code: "device-secret", user_code: "ABCD1234", verification_uri: "https://microsoft.com/devicelogin", expires_in: 900, interval: 5 }),
    ],
    ["/token", () => (answers.shift() ?? (() => json({ error: "authorization_pending" }, 400)))()],
  ]);
  const waits: number[] = [];
  const signIn = new MicrosoftSignIn({
    client: () => ({ clientId: "id-2" }),
    fetch: api.fetch,
    sleep: async (ms) => {
      waits.push(ms);
      await new Promise((resolve) => setImmediate(resolve));
    },
  });
  return { signIn, calls: api.calls, waits };
}

describe("Microsoft sign-in", () => {
  it("shows a code and waits for the owner, slowing down when asked", async () => {
    const { signIn, calls, waits } = microsoft([
      () => json({ error: "authorization_pending" }, 400),
      () => json({ error: "slow_down" }, 400),
      () => json(msIssued),
    ]);
    const started = await signIn.start();
    expect(started).toMatchObject({ userCode: "ABCD1234", verificationUri: "https://microsoft.com/devicelogin" });
    await expect(started.done).resolves.toMatchObject({ refreshToken: "refresh-secret" });
    expect(waits).toEqual([5000, 5000, 10000]);
    expect(form(calls[0]!.body).scope).toBe("offline_access User.Read Mail.ReadWrite Mail.Send");
  });

  it("adds the calendar permission only for booking", async () => {
    const { signIn, calls } = microsoft([() => json({ ...issued, scope: `${MS} Calendars.ReadWrite` })]);
    await (await signIn.start({ calendar: true })).done;
    expect(form(calls[0]!.body).scope).toContain("Calendars.ReadWrite");
  });

  it("notices a permission that was not granted", async () => {
    for (const [scope, calendar] of [["Mail.ReadWrite User.Read", false], [MS, true]] as const) {
      const started = await microsoft([() => json({ ...issued, scope })]).signIn.start({ calendar });
      expect((await failure(started.done)).message).toMatch(/permissions/);
    }
  });

  it("can be cancelled and reports refusal and an expired code without secrets", async () => {
    const cancel = new AbortController();
    const waiting = await microsoft([]).signIn.start({ signal: cancel.signal });
    cancel.abort();
    expect((await failure(waiting.done)).message).toMatch(/cancelled/);
    for (const [code, message] of [["authorization_declined", /cancelled/], ["expired_token", /expired/], ["bad device-secret", /didn't complete/]] as const) {
      const started = await microsoft([() => json({ error: code }, 400)]).signIn.start();
      const error = await failure(started.done);
      expect(error.message).toMatch(message);
      expect(error.message).not.toContain("device-secret");
    }
  });

  it("stores the replaced refresh token", async () => {
    const { signIn } = microsoft([() => json({ ...msIssued, refresh_token: "rotated" })]);
    const save = vi.fn();
    await signIn.tokenSource({ accessToken: "a", refreshToken: "r", expiresAt: 0, scope: "" }, save).accessToken();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ refreshToken: "rotated" }));
  });

  it("is unavailable without a client id", async () => {
    const signIn = new MicrosoftSignIn({ client: () => ({ clientId: "" }), fetch });
    expect(signIn.available()).toBe(false);
    expect((await failure(signIn.start())).message).toMatch(/isn't set up/);
  });
});
