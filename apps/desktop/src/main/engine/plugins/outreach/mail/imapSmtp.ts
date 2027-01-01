/** IMAP + SMTP: Gmail with an app password, Yahoo, Zoho and the owner's own server. */
import { Readable } from "node:stream";
import type { ConnectionOptions } from "node:tls";
import { ImapFlow, type SearchObject } from "imapflow";
import SMTPConnection from "nodemailer/lib/smtp-connection";
import { UserError } from "../../../knowledge";
import { mailServerError, MESSAGE_GONE, smtpSendError } from "./errors";
import { buildMessage, checkEmail, extractMessageIds, lastMessageIds, oneLine, parseEmail } from "./message";
import type { SmtpSecurity } from "./presets";
import { SendError, type IncomingEmail, type IncomingRef, type MailProvider, type OutgoingEmail, type SentEmail } from "./types";

export type ImapSmtpAccount = {
  email: string;
  /** Empty means the email address. */
  username: string;
  password: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: SmtpSecurity;
  saveToSent: boolean;
};

export type ImapSmtpOptions = {
  maxAttachmentBytes?: number;
  timeoutMs?: number;
  /** Extra trusted certificates (tests). Certificate checking itself cannot be turned off. */
  ca?: string;
  /** The email left, but the copy in the Sent folder could not be made. */
  onSentCopyFailed?: () => void;
};

const SENT_FOLDER_NAMES = ["sent", "sent items", "sent messages", "sent mail", "inbox.sent", "[gmail]/sent mail"];
const MAX_DOWNLOAD = 5 * 1024 * 1024;
/** Where a reply can be besides the inbox. */
const ALSO_READ = ["\\All", "\\Archive", "\\Junk"];

/** `ref` is null for the owner's own mail. */
type Listed = { ref: IncomingRef | null; messageId: string };

/** "validity:number" for the inbox, "validity:number:folder" elsewhere. */
function idOf(folder: string, validity: unknown, uid: number): string {
  return folder === "INBOX" ? `${validity}:${uid}` : `${validity}:${uid}:${folder}`;
}

export class ImapSmtpProvider implements MailProvider {
  /** Headers already fetched, per folder, its version (UIDVALIDITY) and message number. */
  private seen = new Map<string, Listed>();
  private open = new Set<ImapFlow | SMTPConnection>();

  constructor(
    private readonly account: ImapSmtpAccount,
    private readonly options: ImapSmtpOptions = {},
  ) {}

  private get user(): string {
    return this.account.username || this.account.email;
  }

  private get tls(): ConnectionOptions {
    return { rejectUnauthorized: true, minVersion: "TLSv1.2", ...(this.options.ca ? { ca: this.options.ca } : {}) };
  }

  private get timeouts() {
    const ms = this.options.timeoutMs;
    return { connectionTimeout: ms ?? 20_000, greetingTimeout: ms ?? 20_000, socketTimeout: ms ?? 60_000 };
  }

  // ---------- connections ----------

  /** One connection per operation, always over TLS from the first byte. */
  private async imap<T>(work: (client: ImapFlow) => Promise<T>): Promise<T> {
    const client = new ImapFlow({
      host: this.account.imapHost,
      port: this.account.imapPort,
      secure: true,
      auth: { user: this.user, pass: this.account.password },
      tls: this.tls,
      logger: false,
      disableAutoIdle: true,
      ...this.timeouts,
    });
    // Failures also reject the pending call; without a listener they would crash the app.
    client.on("error", () => {});
    this.open.add(client);
    try {
      await client.connect();
      const result = await work(client);
      await client.logout().catch(() => {});
      return result;
    } catch (error) {
      throw mailServerError(error);
    } finally {
      client.close();
      this.open.delete(client);
    }
  }

  private async smtp<T>(
    work: (connection: SMTPConnection, step: <R>(run: (done: (error?: Error | null, value?: R) => void) => void) => Promise<R>) => Promise<T>,
  ): Promise<T> {
    const secure = this.account.smtpSecurity === "ssl";
    const connection = new SMTPConnection({
      host: this.account.smtpHost,
      port: this.account.smtpPort,
      secure,
      // Without "ssl" the connection must switch to TLS before the login, or fail.
      requireTLS: !secure,
      tls: this.tls,
      logger: false,
      ...this.timeouts,
    });
    let fail: (error: Error) => void = () => {};
    connection.on("error", (error: Error) => fail(error));
    connection.on("end", () => fail(Object.assign(new Error("closed"), { code: "ECONNECTION" })));
    const step = <R>(run: (done: (error?: Error | null, value?: R) => void) => void) =>
      new Promise<R>((resolve, reject) => {
        fail = reject;
        run((error, value) => (error ? reject(error) : resolve(value as R)));
      });
    this.open.add(connection);
    try {
      await step<void>((done) => connection.connect((error) => done(error)));
      await step((done) => connection.login({ user: this.user, pass: this.account.password }, done));
      const result = await work(connection, step);
      fail = () => {};
      connection.quit();
      return result;
    } catch (error) {
      connection.close();
      throw error;
    } finally {
      this.open.delete(connection);
    }
  }

  // ---------- MailProvider ----------

  async test(): Promise<string> {
    if (!this.account.imapHost || !this.account.smtpHost) throw new UserError("Enter the mail server names.");
    await this.imap(async (client) => void (await client.mailboxOpen("INBOX", { readOnly: true })));
    await this.smtp(async () => {}).catch((error) => {
      throw mailServerError(error);
    });
    return this.account.email;
  }

  async send(email: OutgoingEmail): Promise<SentEmail> {
    const checked = await checkEmail(email, this.options.maxAttachmentBytes ?? 14 * 1024 * 1024);
    const raw = await buildMessage(checked, this.account.email);
    let handedOver = false;
    // Read only once the server has accepted the addresses and asked for the text.
    const content = new Readable({
      read() {
        handedOver = true;
        this.push(raw);
        this.push(null);
      },
    });
    try {
      await this.smtp((connection, step) =>
        step((done) => connection.send({ from: this.account.email, to: [checked.to] }, content, done)),
      );
    } catch (error) {
      throw error instanceof SendError ? error : smtpSendError(error, handedOver);
    }
    if (this.account.saveToSent) await this.copyToSent(raw).catch(() => this.options.onSentCopyFailed?.());
    return { id: checked.messageId, threadKey: null, messageId: checked.messageId };
  }

  private async copyToSent(raw: Buffer): Promise<void> {
    await this.imap(async (client) => {
      const folder = await this.sentFolder(client);
      if (!folder || !(await client.append(folder, raw, ["\\Seen"], new Date()))) throw new Error("No copy");
    });
  }

  private async sentFolder(client: ImapFlow): Promise<string | null> {
    const folders = await client.list();
    const found =
      folders.find((f) => f.specialUse === "\\Sent") ??
      folders.find((f) => SENT_FOLDER_NAMES.includes(f.path.toLowerCase()));
    return found?.path ?? null;
  }

  /** imapflow answers `false` when the server refuses a search; that is not the same as finding nothing. */
  private async search(client: ImapFlow, query: SearchObject): Promise<number[]> {
    const found = await client.search(query, { uid: true });
    if (!found) throw new Error("Search failed");
    return found;
  }

  /** The inbox and the archive, all mail and junk folders. A mail that is in two of them is listed once. */
  async listIncoming(days: number): Promise<IncomingRef[]> {
    const since = new Date(Date.now() - days * 86_400_000);
    return this.imap(async (client) => {
      const others = (await client.list())
        // The server's own flag counts too: not every server announces the extension imapflow looks for.
        .filter((f) => f.path.toUpperCase() !== "INBOX" && ALSO_READ.some((use) => f.specialUse === use || f.flags.has(use)))
        .map((f) => f.path);
      const current = new Map<string, Listed>();
      for (const folder of ["INBOX", ...others]) {
        const mailbox = await client.mailboxOpen(folder, { readOnly: true });
        const found = await this.search(client, { since });
        const key = (uid: number) => idOf(folder, mailbox.uidValidity, uid);
        const fresh = found.filter((uid) => !this.seen.has(key(uid)));
        for (let start = 0; start < fresh.length; start += 200) {
          const rows = await client.fetchAll(
            fresh.slice(start, start + 200).join(","),
            { uid: true, headers: ["from", "in-reply-to", "references", "message-id"] },
            { uid: true },
          );
          for (const row of rows) this.seen.set(key(row.uid), this.toRef(key(row.uid), row.headers));
        }
        for (const uid of found) if (this.seen.has(key(uid))) current.set(key(uid), this.seen.get(key(uid))!);
      }
      this.seen = current;
      const listed = new Set<string>();
      const refs: IncomingRef[] = [];
      for (const { ref, messageId } of current.values()) {
        if (!ref || listed.has(messageId)) continue;
        if (messageId) listed.add(messageId);
        refs.push(ref);
      }
      return refs;
    });
  }

  private toRef(id: string, headers: Buffer | undefined): Listed {
    const lines = (headers?.toString("utf8") ?? "").replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/);
    const value = (name: string) => lines.find((l) => l.toLowerCase().startsWith(`${name}:`))?.slice(name.length + 1) ?? "";
    const messageId = extractMessageIds(value("message-id"))[0] ?? "";
    const from = value("from").toLowerCase();
    const own = this.account.email.toLowerCase();
    if (from.includes(`<${own}>`) || from.trim() === own) return { ref: null, messageId };
    // Oldest first: the direct parent comes last and survives the cap.
    const replyToIds = [...extractMessageIds(value("references")), ...extractMessageIds(value("in-reply-to"))];
    // A parent also listed in References moves to the end.
    return { ref: { id, threadKey: null, replyToIds: lastMessageIds(replyToIds) }, messageId };
  }

  async getMessage(id: string): Promise<IncomingEmail> {
    const [, validity, uid, folder] = /^([^:]*):(\d+)(?::(.+))?$/.exec(id) ?? [];
    return this.imap(async (client) => {
      if (!uid) throw new UserError(MESSAGE_GONE);
      const mailbox = await client.mailboxOpen(folder ?? "INBOX", { readOnly: true });
      if (String(mailbox.uidValidity) !== validity) throw new UserError(MESSAGE_GONE);
      // imapflow fetches with BODY.PEEK, so the message stays unread.
      const row = await client.fetchOne(uid, { source: { maxLength: MAX_DOWNLOAD }, internalDate: true }, { uid: true });
      if (!row || !row.source) throw new UserError(MESSAGE_GONE);
      const { date, ...parsed } = await parseEmail(row.source);
      const received = new Date(row.internalDate ?? date ?? Date.now());
      return { id, threadKey: null, ...parsed, receivedAt: received.toISOString() };
    });
  }

  /** Looks in the Sent folder. Null does not prove the email never left. */
  async findByMessageId(messageId: string): Promise<SentEmail | null> {
    const wanted = oneLine(messageId);
    return this.imap(async (client) => {
      const folder = await this.sentFolder(client);
      if (!folder) return null;
      await client.mailboxOpen(folder, { readOnly: true });
      const uids = await this.search(client, { header: { "message-id": wanted } });
      for (const uid of uids) {
        const row = await client.fetchOne(String(uid), { headers: ["message-id"] }, { uid: true });
        // The server's search matches parts of a value; only an exact match counts.
        if (row && extractMessageIds(row.headers?.toString("utf8")).includes(wanted)) {
          return { id: wanted, threadKey: null, messageId: wanted };
        }
      }
      return null;
    });
  }

  async close(): Promise<void> {
    for (const connection of this.open) connection.close();
    this.open.clear();
  }
}
