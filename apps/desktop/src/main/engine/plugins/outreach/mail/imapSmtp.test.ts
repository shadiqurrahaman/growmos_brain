import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UserError } from "../../../knowledge";
import { createMailProvider } from "./index";
import { ImapSmtpProvider, type ImapSmtpAccount, type ImapSmtpOptions } from "./imapSmtp";
import { incoming, outgoing, OWNER } from "./testing/fixtures";
import { credentials, imapMessage, imapServer, PASSWORD, smtpServer, type SmtpBehaviour } from "./testing/servers";

const servers: { close(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function setup(
  settings: { smtp?: SmtpBehaviour; rejectAppend?: boolean; account?: Partial<ImapSmtpAccount>; options?: ImapSmtpOptions } = {},
) {
  const imap = await imapServer({ rejectAppend: settings.rejectAppend });
  const smtp = await smtpServer(settings.smtp);
  servers.push(imap, smtp);
  const account: ImapSmtpAccount = {
    email: OWNER,
    username: "",
    password: PASSWORD,
    imapHost: "127.0.0.1",
    imapPort: imap.port,
    smtpHost: "127.0.0.1",
    smtpPort: smtp.port,
    smtpSecurity: settings.smtp?.security === "starttls" ? "starttls" : "ssl",
    saveToSent: true,
    ...settings.account,
  };
  const provider = new ImapSmtpProvider(account, { ca: credentials.cert, timeoutMs: 3000, ...settings.options });
  return { imap, smtp, account, provider };
}

const failure = async (work: Promise<unknown>): Promise<Error> => work.then(() => expect.fail("should fail"), (e) => e);

describe("IMAP and SMTP", () => {
  it("tests both logins", async () => {
    const { provider } = await setup();
    await expect(provider.test()).resolves.toBe(OWNER);
  });

  it("explains a wrong password without repeating it, and logs nothing", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));
    const secret = "wrong-secret-xyz";
    const { provider, imap, smtp } = await setup({ account: { password: secret } });
    const error = await failure(provider.test());
    expect(error).toBeInstanceOf(UserError);
    expect(error.message).toMatch(/username or password/);
    const send = await failure(provider.send(outgoing()));
    expect(send).toMatchObject({ outcome: "not_sent" });
    for (const e of [error, send]) expect(`${e.message} ${e.stack} ${JSON.stringify(e)}`).not.toContain(secret);
    expect(logs.flatMap((l) => l.mock.calls)).toEqual([]);
    expect([imap.sent().messages.length, smtp.received.length]).toEqual([0, 0]);
  });

  it("says when the server is down", async () => {
    const { provider, smtp, imap } = await setup();
    await Promise.all([smtp.close(), imap.close()]);
    servers.length = 0;
    expect((await failure(provider.test())).message).toMatch(/Couldn't reach/);
    expect((await failure(provider.listIncoming(14))).message).toMatch(/Couldn't reach/);
    expect(await failure(provider.send(outgoing()))).toMatchObject({ name: "SendError", outcome: "not_sent" });
  });

  it("refuses an untrusted certificate", async () => {
    const { provider } = await setup({ options: { ca: undefined } });
    expect((await failure(provider.test())).message).toMatch(/secure connection/);
  });

  it("uses STARTTLS, and never logs in without it", async () => {
    const good = await setup({ smtp: { security: "starttls" } });
    await good.provider.send(outgoing());
    expect(good.smtp.received).toHaveLength(1);

    const plain = await setup({ smtp: { security: "none" }, account: { smtpSecurity: "starttls" } });
    expect(await failure(plain.provider.send(outgoing()))).toMatchObject({ outcome: "not_sent" });
    expect(plain.smtp.commands.some((c) => c.startsWith("AUTH"))).toBe(false);
  });

  it("sends a reply with an attachment and Bangla text, then copies it to Sent", async () => {
    const folder = await mkdtemp(join(tmpdir(), "growmos-mail-"));
    await writeFile(join(folder, "a.txt"), "file body");
    const { provider, smtp, imap } = await setup();
    const sent = await provider.send(
      outgoing({
        attachments: [{ filename: "a.txt", path: join(folder, "a.txt") }],
        replyTo: { threadKey: null, messageId: "<reply-1@example.test>", references: [] },
      }),
    );
    await rm(folder, { recursive: true, force: true });
    expect(sent).toEqual({ id: outgoing().messageId, threadKey: null, messageId: outgoing().messageId });
    expect(smtp.received).toHaveLength(1);
    expect(smtp.received[0]).toContain("In-Reply-To: <reply-1@example.test>");
    expect(smtp.received[0]).toContain(Buffer.from("file body").toString("base64"));
    expect(imap.sent().messages).toHaveLength(1);
    await expect(provider.findByMessageId(sent.messageId)).resolves.toEqual(sent);
    await expect(provider.findByMessageId("<other@x.test>")).resolves.toBeNull();
  });

  it("does not turn a failed copy to Sent into a failed send", async () => {
    const onSentCopyFailed = vi.fn();
    const { provider, smtp } = await setup({ rejectAppend: true, options: { onSentCopyFailed } });
    await expect(provider.send(outgoing())).resolves.toMatchObject({ messageId: outgoing().messageId });
    expect(onSentCopyFailed).toHaveBeenCalledOnce();
    expect(smtp.received).toHaveLength(1);
  });

  it.each<[string, SmtpBehaviour, "unknown" | "not_sent"]>([
    ["the connection is lost after the text was handed over", { dropAfterData: true }, "unknown"],
    ["the connection is lost before the text", { dropBeforeData: true }, "not_sent"],
    ["the recipient is refused", { rejectRecipient: true }, "not_sent"],
    ["the server refuses the email", { rejectData: true }, "not_sent"],
  ])("when %s the outcome is right and nothing is repeated", async (_, behaviour, outcome) => {
    const { provider, smtp, imap } = await setup({ smtp: behaviour });
    expect(await failure(provider.send(outgoing()))).toMatchObject({ name: "SendError", outcome });
    expect(smtp.commands.filter((c) => c.startsWith("DATA")).length).toBeLessThanOrEqual(1);
    expect(imap.sent().messages).toHaveLength(0);
  });

  it("ends a send that is waiting when the provider is closed", async () => {
    const { provider, smtp } = await setup({ smtp: { hangAfterData: true }, options: { timeoutMs: 60_000 } });
    const sending = failure(provider.send(outgoing()));
    await vi.waitFor(() => expect(smtp.received).toHaveLength(1));
    await provider.close();
    expect(await sending).toMatchObject({ outcome: "unknown" });
  });

  it("lists and reads replies without marking them read", async () => {
    const { provider, imap } = await setup();
    imap.inbox().messages.push(
      imapMessage(1, incoming()),
      imapMessage(2, incoming({ from: OWNER, messageId: "<own@x.test>" })),
    );
    const refs = await provider.listIncoming(14);
    expect(refs).toEqual([
      { id: "7:1", threadKey: null, replyToIds: ["<first@example.test>", "<abc-123@growmos.example.test>"] },
    ]);
    const message = await provider.getMessage("7:1");
    expect(message).toMatchObject({
      id: "7:1",
      messageId: "<reply-1@example.test>",
      fromEmail: "lead@example.test",
      fromName: "রহিম উদ্দিন",
      subject: "Re: প্রস্তাব",
      body: "হ্যাঁ, আগ্রহী।",
    });
    expect(Date.parse(message.receivedAt)).toBeGreaterThan(Date.now() - 60_000);
    expect(imap.state.commands.some((c) => c.startsWith("SELECT") || c.startsWith("UID STORE"))).toBe(false);
    expect(imap.state.commands.filter((c) => c.startsWith("UID FETCH")).every((c) => !/ BODY\[/.test(c))).toBe(true);
  });

  it("fetches headers once per mailbox version", async () => {
    const { provider, imap } = await setup();
    imap.inbox().messages.push(imapMessage(1, incoming()));
    const headerFetches = () => imap.state.commands.filter((c) => c.includes("HEADER.FIELDS")).length;
    await provider.listIncoming(14);
    await expect(provider.listIncoming(14)).resolves.toHaveLength(1);
    expect(headerFetches()).toBe(1);
    imap.state.uidValidity = 8;
    await expect(provider.listIncoming(14)).resolves.toMatchObject([{ id: "8:1" }]);
    expect(headerFetches()).toBe(2);
    expect((await failure(provider.getMessage("7:1"))).message).toMatch(/no longer/);
  });

  it("copes with a very long References header", async () => {
    const { provider, imap } = await setup();
    const ids = Array.from({ length: 60_000 }, (_, i) => `<${i}@x.test>`);
    imap.inbox().messages.push(imapMessage(1, incoming({ inReplyTo: ids.join("\r\n ") })));
    const start = performance.now();
    const [ref] = await provider.listIncoming(14);
    expect(performance.now() - start).toBeLessThan(5000);
    expect(ref!.replyToIds).toHaveLength(100);
    expect(ref!.replyToIds.at(-1)).toBe("<59999@x.test>");
  });

  it("reads many messages in batches", async () => {
    const { provider, imap } = await setup();
    for (let uid = 1; uid <= 450; uid++) imap.inbox().messages.push(imapMessage(uid, incoming({ messageId: `<r${uid}@x.test>` })));
    await expect(provider.listIncoming(14)).resolves.toHaveLength(450);
    expect(imap.state.commands.filter((c) => c.includes("HEADER.FIELDS"))).toHaveLength(3);
  });

  it("also reads the archive, all mail and junk folders, and lists a mail once", async () => {
    const { provider, imap } = await setup();
    const inArchive = imapMessage(3, incoming({ messageId: "<archived@x.test>" }));
    imap.inbox().messages.push(imapMessage(1, incoming()));
    imap.state.folders.push(
      { name: "All Mail", flags: "\\All", messages: [imapMessage(2, incoming()), inArchive] },
      { name: "Spam", flags: "\\Junk", messages: [imapMessage(4, incoming({ messageId: "<spam@x.test>" }))] },
      { name: "Trash", flags: "\\Trash", messages: [imapMessage(5, incoming({ messageId: "<binned@x.test>" }))] },
    );
    const refs = await provider.listIncoming(14);
    expect(refs.map((r) => r.id).sort()).toEqual(["7:1", "7:3:All Mail", "7:4:Spam"]);
    await expect(provider.getMessage("7:4:Spam")).resolves.toMatchObject({ messageId: "<spam@x.test>" });
    expect(imap.state.commands.some((c) => c.startsWith("SELECT"))).toBe(false);
  });

  it("ignores the spaces Google puts in app passwords", async () => {
    const { account } = await setup();
    const provider = createMailProvider({ ...account, type: "gmail_app_password", password: "a b" });
    expect(provider).toBeInstanceOf(ImapSmtpProvider);
  });
});
