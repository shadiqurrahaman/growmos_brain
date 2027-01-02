/** What every mailbox type (IMAP/SMTP, Gmail, Outlook, the test mailbox) offers the outreach engine. */

export type MailAttachment = { filename: string; path: string };

export type OutgoingEmail = {
  to: string;
  toName: string | null;
  fromName: string;
  subject: string;
  /** Plain text. */
  body: string;
  attachments: MailAttachment[];
  /** Made and stored by the caller before sending, so a send with an unknown outcome can be looked up. With < and >. */
  messageId: string;
  /** Set when this email continues a conversation. */
  replyTo: { threadKey: string | null; messageId: string; references: string[] } | null;
};

export type SentEmail = {
  /** The provider's own id of the sent message. */
  id: string;
  /** Gmail thread / Outlook conversation; null for IMAP mailboxes. */
  threadKey: string | null;
  /** The Message-ID the email really carries: some providers replace ours. */
  messageId: string;
};

/** A received email before it is downloaded. IMAP matches on replyToIds, the others on threadKey. */
export type IncomingRef = { id: string; threadKey: string | null; replyToIds: string[] };

export type IncomingEmail = {
  id: string;
  threadKey: string | null;
  messageId: string;
  fromEmail: string;
  fromName: string;
  subject: string;
  /** Plain text without the quoted earlier messages. */
  body: string;
  receivedAt: string;
};

/**
 * Why a send failed. `not_sent`: nothing left, trying again is safe.
 * `unknown`: the email may have left, so it must never be repeated without checking.
 */
export type SendOutcome = "not_sent" | "unknown";

/** Thrown by `send`. `message` is a plain sentence for the owner. Any other error from `send` counts as `unknown`. */
export class SendError extends Error {
  constructor(
    message: string,
    readonly outcome: SendOutcome,
    /** The mailbox refused the sign-in: it has to be connected again. */
    readonly login = false,
  ) {
    super(message);
    this.name = "SendError";
  }
}

export interface MailProvider {
  /** Logs in (reading and sending) and returns the mailbox address. Throws a UserError on failure. */
  test(): Promise<string>;
  /** The name this mailbox sends with, when the provider tells ("" = none set). */
  ownName?(): Promise<string>;
  /** Sends one email, once. Never repeats by itself. Throws SendError. */
  send(email: OutgoingEmail): Promise<SentEmail>;
  /** Emails received in the last `days` days. May leave out ones it has already returned. */
  listIncoming(days: number): Promise<IncomingRef[]>;
  getMessage(id: string): Promise<IncomingEmail>;
  /** Looks for an email we sent, to settle an unknown outcome. Null when it is not in the mailbox. */
  findByMessageId(messageId: string): Promise<SentEmail | null>;
  close(): Promise<void>;
}
