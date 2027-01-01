import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GmailProvider } from "./gmail";
import { fakeApi, json, type Route } from "./testing/fakeApi";
import { incoming, outgoing, OWNER } from "./testing/fixtures";

const sentOk: Route = ["POST /upload/", () => json({ id: "m1", threadId: "t1" })];
const metadata: Route = [
  "format=metadata",
  () => json({ threadId: "t1", labelIds: ["SENT"], payload: { headers: [{ name: "Message-Id", value: "<new@google.test>" }] } }),
];
const profile: Route = ["/profile", () => json({ emailAddress: OWNER })];

function gmail(...routes: Route[]) {
  const api = fakeApi(routes);
  return { ...api, provider: new GmailProvider({ ...api.options, email: OWNER }) };
}

const failure = async (work: Promise<unknown>): Promise<Error> => work.then(() => expect.fail("should fail"), (e) => e);
const sends = (calls: { line: string }[]) => calls.filter((c) => c.line.startsWith("POST")).length;

describe("Gmail", () => {
  it("tests the sign-in and sends a reply in its thread, once", async () => {
    const { provider, calls } = gmail(profile, sentOk, metadata);
    await expect(provider.test()).resolves.toBe(OWNER);
    const sent = await provider.send(
      outgoing({ replyTo: { threadKey: "t1", messageId: "<reply-1@example.test>", references: [] } }),
    );
    expect(sent).toEqual({ id: "m1", threadKey: "t1", messageId: "<new@google.test>" });
    const post = calls.find((c) => c.line.startsWith("POST"))!;
    expect(post.body).toContain('{"threadId":"t1"}');
    expect(post.body).toContain("In-Reply-To: <reply-1@example.test>");
    expect(post.body).toContain(Buffer.from("রহিম").toString("base64").slice(0, 6));
    expect(sends(calls)).toBe(1);
  });

  it("sends attachments", async () => {
    const folder = await mkdtemp(join(tmpdir(), "growmos-mail-"));
    await writeFile(join(folder, "a.txt"), "file body");
    const { provider, calls } = gmail(profile, sentOk, metadata);
    await provider.send(outgoing({ attachments: [{ filename: "a.txt", path: join(folder, "a.txt") }] }));
    await rm(folder, { recursive: true, force: true });
    expect(calls.find((c) => c.line.startsWith("POST"))!.body).toContain(Buffer.from("file body").toString("base64"));
  });

  it("says nothing was sent when the check before sending fails", async () => {
    const { provider, calls } = gmail(["/profile", () => json({}, 500)]);
    expect(await failure(provider.send(outgoing()))).toMatchObject({ outcome: "not_sent" });
    expect(sends(calls)).toBe(0);
  });

  it("reports success even when reading the Message-ID back fails", async () => {
    const { provider } = gmail(profile, sentOk, ["format=metadata", () => json({}, 404)]);
    await expect(provider.send(outgoing())).resolves.toMatchObject({ id: "m1", messageId: outgoing().messageId });
  });

  it.each<[string, () => Response, "unknown" | "not_sent"]>([
    ["refuses", () => json({ error: "no" }, 400), "not_sent"],
    ["is too busy", () => json({}, 429), "not_sent"],
    ["rejects the token", () => json({}, 401), "not_sent"],
    ["breaks", () => json({}, 500), "unknown"],
    ["drops the connection", () => { throw new Error("net::ERR_CONNECTION_RESET"); }, "unknown"],
    ["cannot be reached", () => { throw new Error("net::ERR_NAME_NOT_RESOLVED"); }, "not_sent"],
    ["answers nonsense", () => new Response("<html>", { status: 200 }), "unknown"],
  ])("when the server %s on send, it is never repeated", async (_, answer, outcome) => {
    const { provider, calls } = gmail(profile, ["POST /upload/", answer]);
    expect(await failure(provider.send(outgoing()))).toMatchObject({ name: "SendError", outcome });
    expect(sends(calls)).toBe(1);
  });

  it("renews an expired token once, before sending", async () => {
    const { provider, calls, tokens } = gmail(
      ["/profile", (_, call) => (call.token === "token-1" ? json({}, 401) : json({ emailAddress: OWNER }))],
      sentOk,
      metadata,
    );
    await provider.send(outgoing());
    expect(tokens.refreshed).toBe(1);
    expect(sends(calls)).toBe(1);
    expect(calls.find((c) => c.line.startsWith("POST"))!.token).toBe("token-2");
  });

  it("asks to reconnect when the new token is refused too, without showing any token", async () => {
    const { provider, calls, tokens } = gmail(["/profile", () => json({ error: "bad token-1" }, 401)]);
    const error = await failure(provider.test());
    expect(error.message).toBe("Google sign-in expired. Reconnect this account.");
    expect(tokens.refreshed).toBe(1);
    expect(calls).toHaveLength(2);
  });

  it("waits and tries reading again when Google is busy", async () => {
    let count = 0;
    const { provider, waits } = gmail([
      "/profile",
      () => (++count < 3 ? new Response("", { status: 429, headers: { "retry-after": "2" } }) : json({ emailAddress: OWNER })),
    ]);
    await expect(provider.test()).resolves.toBe(OWNER);
    expect(waits).toEqual([2000, 2000]);
    const broken = gmail(["/profile", () => json({}, 503)]);
    expect((await failure(broken.provider.test())).message).toMatch(/having problems/);
    expect(broken.calls).toHaveLength(3);
  });

  it("says when the server is down", async () => {
    const { provider } = gmail(["/", () => { throw new Error("net::ERR_INTERNET_DISCONNECTED"); }]);
    expect((await failure(provider.test())).message).toMatch(/Couldn't reach Google/);
  });

  it("lists every page and reads a message", async () => {
    const { provider, calls } = gmail(
      ["pageToken=p2", () => json({ messages: [{ id: "b", threadId: "t2" }] })],
      ["/messages?q=", () => json({ messages: [{ id: "a", threadId: "t1" }], nextPageToken: "p2" })],
      ["format=raw", () => json({ id: "a", threadId: "t1", internalDate: "1798761600000", raw: Buffer.from(incoming()).toString("base64url") })],
    );
    await expect(provider.listIncoming(14)).resolves.toEqual([
      { id: "a", threadKey: "t1", replyToIds: [] },
      { id: "b", threadKey: "t2", replyToIds: [] },
    ]);
    // Everything received, archived and spam too.
    expect(decodeURIComponent(calls[0]!.line)).toContain("q=-from:me+-in:sent+-in:drafts+-in:trash+newer_than:14d");
    expect(calls[0]!.line).toContain("includeSpamTrash=true");
    await expect(provider.getMessage("a")).resolves.toMatchObject({
      threadKey: "t1",
      body: "হ্যাঁ, আগ্রহী।",
      fromEmail: "lead@example.test",
      receivedAt: new Date(1798761600000).toISOString(),
    });
  });

  it("finds only a really sent email by Message-ID", async () => {
    const found = gmail(["/messages?q=", () => json({ messages: [{ id: "m1", threadId: "t1" }] })], metadata);
    await expect(found.provider.findByMessageId("<a@x.test>")).resolves.toMatchObject({ id: "m1", threadKey: "t1" });
    expect(decodeURIComponent(found.calls[0]!.line)).toContain("rfc822msgid:a@x.test");
    const draft = gmail(
      ["/messages?q=", () => json({ messages: [{ id: "d", threadId: "t" }] })],
      ["format=metadata", () => json({ threadId: "t", labelIds: ["DRAFT"] })],
    );
    await expect(draft.provider.findByMessageId("<a@x.test>")).resolves.toBeNull();
  });
});
