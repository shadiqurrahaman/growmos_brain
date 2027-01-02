/** Gmail through the Gmail API (Sign in with Google). */
import { randomUUID } from "node:crypto";
import { Api, type ApiOptions } from "./api";
import { apiSendError, apiUserError, LoginError, MAY_HAVE_LEFT } from "./errors";
import { buildMessage, checkEmail, extractMessageIds, parseEmail } from "./message";
import { SendError, type IncomingEmail, type IncomingRef, type MailProvider, type OutgoingEmail, type SentEmail } from "./types";

const BASE = "https://gmail.googleapis.com/gmail/v1/users/me";
const UPLOAD = "https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=multipart";
const MAX_PAGES = 200;

type Listing = { messages?: { id: string; threadId: string }[]; nextPageToken?: string };
type Metadata = { labelIds?: string[]; threadId: string; payload?: { headers?: { name: string; value: string }[] } };

export type GmailOptions = ApiOptions & {
  /** The mailbox address, used as the sender. */
  email: string;
  maxAttachmentBytes?: number;
};

export class GmailProvider implements MailProvider {
  private readonly api: Api;

  constructor(private readonly options: GmailOptions) {
    this.api = new Api(options);
  }

  private async friendly<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw apiUserError("Google", error);
    }
  }

  async test(): Promise<string> {
    return this.friendly(async () => (await this.api.json<{ emailAddress: string }>(`${BASE}/profile`)).emailAddress);
  }

  async ownName(): Promise<string> {
    const { sendAs } = await this.api.json<{ sendAs?: { displayName?: string; isPrimary?: boolean }[] }>(`${BASE}/settings/sendAs`);
    return sendAs?.find((s) => s.isPrimary)?.displayName ?? "";
  }

  private metadata(id: string): Promise<Metadata> {
    return this.api.json<Metadata>(`${BASE}/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=Message-ID`);
  }

  private messageIdOf(message: Metadata): string {
    const header = message.payload?.headers?.find((h) => h.name.toLowerCase() === "message-id");
    return extractMessageIds(header?.value)[0] ?? "";
  }

  async send(email: OutgoingEmail): Promise<SentEmail> {
    const checked = await checkEmail(email, this.options.maxAttachmentBytes ?? 18 * 1024 * 1024);
    const raw = await buildMessage(checked, this.options.email);
    const boundary = `growmos-${randomUUID()}`;
    const threadId = email.replyTo?.threadKey;
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(threadId ? { threadId } : {})}` +
          `\r\n--${boundary}\r\ncontent-type: message/rfc822\r\n\r\n`,
      ),
      raw,
      Buffer.from(`\r\n--${boundary}--`),
    ]);
    // A cheap read first: an old token is renewed here, so the send itself happens only once.
    // Nothing has left yet, whatever goes wrong with it.
    await this.api.call(`${BASE}/profile`).catch((error) => {
      const why = apiUserError("Google", error);
      throw new SendError(why.message, "not_sent", why instanceof LoginError);
    });
    let sent: { id: string; threadId: string };
    try {
      const response = await this.api.once(UPLOAD, {
        method: "POST",
        headers: { "content-type": `multipart/related; boundary=${boundary}` },
        body: new Uint8Array(body),
      });
      sent = (await response.json()) as typeof sent;
      if (!sent.id) throw new SendError(MAY_HAVE_LEFT, "unknown");
    } catch (error) {
      throw apiSendError("Google", error);
    }
    // The email has left: failing to read it back must not look like a failed send.
    const actual = await this.metadata(sent.id).then((m) => this.messageIdOf(m), () => "");
    return { id: sent.id, threadKey: sent.threadId, messageId: actual || checked.messageId };
  }

  async listIncoming(days: number): Promise<IncomingRef[]> {
    return this.friendly(async () => {
      const refs: IncomingRef[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        // Archived mail and spam too: a reply there is still a reply.
        const q = `-from:me -in:sent -in:drafts -in:trash newer_than:${Math.ceil(days)}d`;
        const query = new URLSearchParams({ q, maxResults: "500", includeSpamTrash: "true" });
        if (pageToken) query.set("pageToken", pageToken);
        const listing = await this.api.json<Listing>(`${BASE}/messages?${query}`);
        for (const m of listing.messages ?? []) refs.push({ id: m.id, threadKey: m.threadId, replyToIds: [] });
        pageToken = listing.nextPageToken;
        if (!pageToken) break;
      }
      return refs;
    });
  }

  async getMessage(id: string): Promise<IncomingEmail> {
    return this.friendly(async () => {
      const message = await this.api.json<{ id: string; threadId: string; internalDate?: string; raw: string }>(
        `${BASE}/messages/${encodeURIComponent(id)}?format=raw`,
      );
      const { date, ...parsed } = await parseEmail(Buffer.from(message.raw, "base64url"));
      const received = message.internalDate ? new Date(Number(message.internalDate)) : (date ?? new Date());
      return { id: message.id, threadKey: message.threadId, ...parsed, receivedAt: received.toISOString() };
    });
  }

  async findByMessageId(messageId: string): Promise<SentEmail | null> {
    return this.friendly(async () => {
      const query = new URLSearchParams({
        q: `rfc822msgid:${messageId.replace(/[<>\s]/g, "")}`,
        includeSpamTrash: "true",
      });
      const listing = await this.api.json<Listing>(`${BASE}/messages?${query}`);
      for (const item of listing.messages ?? []) {
        const message = await this.metadata(item.id);
        // Only something that was really sent counts, not a draft or a received copy.
        if (message.labelIds?.includes("SENT")) {
          return { id: item.id, threadKey: item.threadId, messageId: this.messageIdOf(message) || messageId };
        }
      }
      return null;
    });
  }

  async close(): Promise<void> {}
}
