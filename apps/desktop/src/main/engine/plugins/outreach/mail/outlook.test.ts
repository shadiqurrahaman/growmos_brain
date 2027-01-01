import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OutlookProvider } from "./outlook";
import { fakeApi, json, type Route } from "./testing/fakeApi";
import { outgoing, OWNER } from "./testing/fixtures";

const draft = { id: "d1", conversationId: "c1", internetMessageId: "<real@outlook.test>" };
const sendOk: Route = ["/messages/d1/send", () => new Response(null, { status: 202 })];
const create: Route = ["POST /v1.0/me/messages", () => json(draft, 201)];
const read: Route = ["GET /v1.0/me/messages/d1", () => json(draft)];

function outlook(...routes: Route[]) {
  const api = fakeApi(routes);
  return { ...api, provider: new OutlookProvider({ ...api.options, email: OWNER }) };
}

const failure = async (work: Promise<unknown>): Promise<Error> => work.then(() => expect.fail("should fail"), (e) => e);
const lines = (calls: { line: string }[]) => calls.map((c) => c.line);

describe("Outlook", () => {
  it("tests the sign-in", async () => {
    const { provider } = outlook(["/mailFolders/inbox", () => json({ id: "x" })], ["/v1.0/me", () => json({ mail: OWNER })]);
    await expect(provider.test()).resolves.toBe(OWNER);
  });

  it("sends a new email through a draft, once", async () => {
    const { provider, calls } = outlook(sendOk, create, read);
    await expect(provider.send(outgoing())).resolves.toEqual({ id: "d1", threadKey: "c1", messageId: "<real@outlook.test>" });
    const body = JSON.parse(calls[0]!.body);
    expect(body).toMatchObject({ subject: outgoing().subject, internetMessageId: outgoing().messageId });
    expect(body.toRecipients[0].emailAddress).toEqual({ address: "lead@example.test", name: "রহিম উদ্দিন" });
    expect(body.body.content).toContain("কেমন আছেন?");
    expect(calls.filter((c) => c.line.includes("/send"))).toHaveLength(1);
    expect(calls.every((c) => c.headers.prefer === 'IdType="ImmutableId"')).toBe(true);
  });

  it("replies inside the conversation, with small and large attachments", async () => {
    const folder = await mkdtemp(join(tmpdir(), "growmos-mail-"));
    await writeFile(join(folder, "small.txt"), "small");
    await writeFile(join(folder, "big.bin"), Buffer.alloc(4 * 1024 * 1024, 1));
    const { provider, calls } = outlook(
      ["filter=internetMessageId", () => json({ value: [{ id: "orig", conversationId: "c1", isDraft: false }] })],
      ["/messages/orig/createReply", () => json(draft, 201)],
      ["PATCH /v1.0/me/messages/d1", () => json(draft)],
      ["/createUploadSession", () => json({ uploadUrl: "https://upload.example.test/session" })],
      ["POST /v1.0/me/messages/d1/attachments", () => json({}, 201)],
      ["PUT /session", () => json({}, 200)],
      sendOk,
      read,
    );
    await provider.send(
      outgoing({
        replyTo: { threadKey: "c1", messageId: "<reply-1@example.test>", references: [] },
        attachments: [
          { filename: "small.txt", path: join(folder, "small.txt") },
          { filename: "big.bin", path: join(folder, "big.bin") },
        ],
      }),
    );
    await rm(folder, { recursive: true, force: true });
    const puts = calls.filter((c) => c.line.startsWith("PUT"));
    expect(puts.map((c) => c.headers["content-range"])).toEqual([
      "bytes 0-3276799/4194304",
      "bytes 3276800-4194303/4194304",
    ]);
    expect(puts.every((c) => c.token === "")).toBe(true);
    expect(lines(calls).some((l) => l.includes("orig/createReply"))).toBe(true);
    expect(lines(calls).at(-1)).toBe("POST /v1.0/me/messages/d1/send");
  });

  it("removes the draft and says nothing was sent when preparing fails", async () => {
    const { provider, calls } = outlook(
      create,
      ["GET /v1.0/me/messages/d1", () => json({}, 500)],
      ["DELETE", () => new Response(null, { status: 204 })],
    );
    expect(await failure(provider.send(outgoing()))).toMatchObject({ outcome: "not_sent" });
    expect(lines(calls).some((l) => l.startsWith("DELETE"))).toBe(true);
    expect(lines(calls).some((l) => l.includes("/send"))).toBe(false);
  });

  it.each<[string, () => Response, "unknown" | "not_sent"]>([
    ["refuses", () => json({}, 403), "not_sent"],
    ["rejects the token", () => json({}, 401), "not_sent"],
    ["times out", () => json({}, 504), "unknown"],
    ["drops the connection", () => { throw new Error("socket hang up"); }, "unknown"],
  ])("when the server %s on send, it is never repeated", async (_, answer, outcome) => {
    const { provider, calls } = outlook(["/messages/d1/send", answer], create, read);
    expect(await failure(provider.send(outgoing()))).toMatchObject({ name: "SendError", outcome });
    expect(calls.filter((c) => c.line.includes("/send"))).toHaveLength(1);
  });

  it("renews an expired token once, and reports a lasting refusal", async () => {
    const renewed = outlook(
      ["/mailFolders/inbox", () => json({ id: "x" })],
      ["/v1.0/me", (_, call) => (call.token === "token-1" ? json({}, 401) : json({ mail: OWNER }))],
    );
    await expect(renewed.provider.test()).resolves.toBe(OWNER);
    expect(renewed.tokens.refreshed).toBe(1);
    const refused = outlook(["/v1.0/me", () => json({ error: "token-2 is wrong" }, 401)]);
    expect((await failure(refused.provider.test())).message).toBe("Microsoft sign-in expired. Reconnect this account.");
  });

  it("says when the server is down", async () => {
    const { provider } = outlook(["/", () => { throw new Error("net::ERR_CONNECTION_REFUSED"); }]);
    expect((await failure(provider.listIncoming(14))).message).toMatch(/Couldn't reach Microsoft/);
    expect(await failure(provider.send(outgoing()))).toMatchObject({ outcome: "not_sent" });
  });

  it("lists every page of all folders but sent, drafts and deleted, leaves out own mail, and keeps the token on Graph", async () => {
    const next = "https://graph.microsoft.com/v1.0/me/messages?page=2";
    const folder = (name: string): Route => [`/me/mailFolders/${name}?`, () => json({ id: `f-${name}` })];
    const { provider, calls } = outlook(
      ["page=2", () => json({ value: [{ id: "b", conversationId: "c2" }], "@odata.nextLink": "https://evil.example.test/x" })],
      folder("sentitems"),
      folder("drafts"),
      folder("deleteditems"),
      [
        "/me/messages?",
        () =>
          json({
            value: [
              { id: "a", conversationId: "c1", from: { emailAddress: { address: "lead@example.test" } } },
              { id: "me", conversationId: "c1", from: { emailAddress: { address: OWNER.toUpperCase() } } },
              { id: "unsent", conversationId: "c1", isDraft: true },
              { id: "out", conversationId: "c1", parentFolderId: "f-sentitems" },
              { id: "binned", conversationId: "c1", parentFolderId: "f-deleteditems" },
            ],
            "@odata.nextLink": next,
          }),
      ],
    );
    await expect(provider.listIncoming(14)).resolves.toEqual([
      { id: "a", threadKey: "c1", replyToIds: [] },
      { id: "b", threadKey: "c2", replyToIds: [] },
    ]);
    expect(calls).toHaveLength(5);
  });

  it("reads a message as text", async () => {
    const { provider } = outlook([
      "/me/messages/a%2F1",
      () =>
        json({
          id: "a/1",
          conversationId: "c1",
          internetMessageId: "<r@x.test>",
          subject: "Re: প্রস্তাব",
          from: { emailAddress: { address: "Lead@Example.Test", name: "রহিম" } },
          uniqueBody: { contentType: "html", content: "<p>হ্যাঁ</p>" },
          receivedDateTime: "2026-12-30T10:00:00Z",
        }),
    ]);
    await expect(provider.getMessage("a/1")).resolves.toMatchObject({
      fromEmail: "lead@example.test",
      body: "হ্যাঁ",
      receivedAt: "2026-12-30T10:00:00.000Z",
    });
  });

  it("finds a sent email, never an unsent draft", async () => {
    const found = outlook(["filter=", () => json({ value: [{ ...draft, isDraft: false }] })]);
    await expect(found.provider.findByMessageId("<a'b@x.test>")).resolves.toMatchObject({ id: "d1" });
    expect(decodeURIComponent(found.calls[0]!.line)).toContain("'<a''b@x.test>'");
    const unsent = outlook(["filter=", () => json({ value: [{ ...draft, isDraft: true }] })]);
    await expect(unsent.provider.findByMessageId("<a@x.test>")).resolves.toBeNull();
  });
});
