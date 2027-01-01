import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { UserError } from "../../knowledge";
import { LoginError, MESSAGE_GONE } from "./mail/errors";
import type { IncomingEmail, IncomingRef, MailProvider, OutgoingEmail, SentEmail } from "./mail/types";
import type { MailAccountConfig, MailProviderFactory, SignIns } from "./accounts";

/** `to` is the mailbox it arrived in; without one it shows up in every mailbox (it answers nothing we sent). */
export type FakeIncoming = IncomingEmail & { replyToIds?: string[]; to?: string };

/** "Sign in with Google" for test runs: no browser; calendar permission only when asked for. */
export const fakeSignIns = (): SignIns => ({
  google: {
    available: () => true,
    signIn: async ({ calendar }) => ({
      accessToken: "test",
      refreshToken: "test",
      expiresAt: Date.now() + 3_600_000,
      scope: ["gmail.send", "gmail.readonly", ...(calendar ? ["calendar.events", "calendar.freebusy"] : [])].join(" "),
    }),
  },
});

/**
 * Mailboxes in memory for tests and test runs (GROWMOS_FAKE_AI=1): no network, nothing leaves the PC. They know no
 * more than the real connectors: an app password mailbox has no conversation ids, Google and Microsoft give no
 * Message-IDs of what a mail answers, each mailbox has its own inbox, and only the asked days are listed.
 */
export class FakeMailbox {
  sent: (OutgoingEmail & { id: string; from: string; threadKey: string })[] = [];
  incoming: FakeIncoming[] = [];
  /** Ids of the received emails that were downloaded. */
  fetched: string[] = [];
  /** How many times an inbox was listed. */
  listed = 0;
  /** Providers made and closed. */
  made = 0;
  closed = 0;
  /** Set by tests: thrown by the next send, after keeping the email when `left` is true. */
  failNext: { error: Error; left?: boolean } | null = null;
  /** Set by tests: sends wait for it, so something else can happen while an email is on its way. */
  gate: Promise<void> | null = null;
  /** Set by tests: the same for looking an email up. */
  findGate: Promise<void> | null = null;
  /** Set by tests: the address "Sign in with ..." gives. */
  signedInAs = "signed.in@example.test";
  /** Set by tests: thrown when the inbox is listed. */
  listError: Error | null = null;
  /** Set by tests: downloading these emails fails. */
  failDownload = new Set<string>();

  now: () => Date = () => new Date();
  /** The days asked for at each listing. */
  days: number[] = [];

  /**
   * Test runs: a JSON file `[{ "id", "from", "body", "subject"? }]`. Each one arrives as a reply to the last email
   * sent to that address.
   */
  constructor(private incomingFile?: string) {}

  readonly factory: MailProviderFactory = (account) => {
    this.made++;
    return new FakeMailProvider(this, account);
  };

  /** A reply to the newest email sent to `from`. */
  reply(from: string, body: string, id = `in-${randomUUID()}`, extra: Partial<FakeIncoming> = {}): FakeIncoming {
    const sent = [...this.sent].reverse().find((m) => m.to === from);
    const mail: FakeIncoming = {
      id,
      threadKey: sent?.threadKey ?? null,
      replyToIds: sent ? [sent.messageId] : [],
      to: sent?.from,
      messageId: `<${id}@their.test>`,
      fromEmail: from,
      fromName: "",
      subject: sent ? `Re: ${sent.subject}` : "Hello",
      body,
      receivedAt: this.now().toISOString(),
      ...extra,
    };
    this.incoming.push(mail);
    return mail;
  }

  readFile() {
    if (!this.incomingFile || !existsSync(this.incomingFile)) return;
    let list: { id: string; from: string; body: string; subject?: string }[] = [];
    try {
      list = JSON.parse(readFileSync(this.incomingFile, "utf8"));
    } catch {
      return; // half written
    }
    for (const m of list) {
      if (!this.incoming.some((x) => x.id === m.id)) this.reply(m.from, m.body, m.id, m.subject ? { subject: m.subject } : {});
    }
  }
}

export class FakeMailProvider implements MailProvider {
  constructor(
    private box: FakeMailbox,
    private account: MailAccountConfig,
  ) {}

  /** Google and Microsoft group mail into conversations; an app password mailbox is read over IMAP. */
  private get conversations() {
    return this.account.auth === "google" || this.account.auth === "microsoft";
  }

  private arrivedHere(m: FakeIncoming) {
    return !m.to || m.to === this.account.email;
  }

  async test(): Promise<string> {
    if (this.account.password === "wrong") throw new LoginError("The mailbox refused that password.");
    return this.account.email || this.box.signedInAs;
  }

  async send(email: OutgoingEmail): Promise<SentEmail> {
    if (this.box.gate) await this.box.gate;
    const fail = this.box.failNext;
    this.box.failNext = null;
    const id = randomUUID();
    const threadKey = email.replyTo?.threadKey ?? `thread-${id}`;
    if (!fail || fail.left) this.box.sent.push({ ...email, id, threadKey, from: this.account.email });
    if (fail) throw fail.error;
    return { id, threadKey: this.conversations ? threadKey : null, messageId: email.messageId };
  }

  async listIncoming(days: number): Promise<IncomingRef[]> {
    this.box.listed++;
    this.box.days.push(days);
    if (this.box.listError) throw this.box.listError;
    this.box.readFile();
    const since = this.box.now().getTime() - days * 86_400_000;
    return this.box.incoming
      .filter((m) => this.arrivedHere(m) && Date.parse(m.receivedAt) >= since)
      .map((m) =>
        this.conversations ? { id: m.id, threadKey: m.threadKey, replyToIds: [] } : { id: m.id, threadKey: null, replyToIds: m.replyToIds ?? [] },
      );
  }

  async getMessage(id: string): Promise<IncomingEmail> {
    if (this.box.failDownload.has(id)) throw new UserError("Couldn't reach the mail server.");
    const found = this.box.incoming.find((m) => m.id === id && this.arrivedHere(m));
    if (!found) throw new UserError(MESSAGE_GONE);
    this.box.fetched.push(id);
    const { replyToIds: _ids, to: _to, ...mail } = found;
    return this.conversations ? mail : { ...mail, threadKey: null };
  }

  async findByMessageId(messageId: string): Promise<SentEmail | null> {
    if (this.box.findGate) await this.box.findGate;
    const found = this.box.sent.find((m) => m.messageId === messageId && m.from === this.account.email);
    return found ? { id: found.id, threadKey: this.conversations ? found.threadKey : null, messageId } : null;
  }

  async close(): Promise<void> {
    this.box.closed++;
  }
}
