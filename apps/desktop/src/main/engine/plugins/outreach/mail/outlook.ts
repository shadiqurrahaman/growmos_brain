/** Outlook.com and Microsoft 365 through Microsoft Graph. */
import { Api, type ApiOptions } from "./api";
import { apiSendError, apiUserError } from "./errors";
import { checkEmail, htmlToText, oneLine, stripQuoted, type CheckedEmail } from "./message";
import { type IncomingEmail, type IncomingRef, type MailProvider, type OutgoingEmail, type SentEmail } from "./types";

const GRAPH = "https://graph.microsoft.com/v1.0";
const MAX_PAGES = 200;
/** Every other folder can hold a reply: inbox, archive, junk, the owner's own folders. */
const NOT_RECEIVED = ["sentitems", "drafts", "deleteditems"];
/** Larger files need an upload session. Chunks must be multiples of 320 KiB. */
const SMALL_FILE = 3 * 1024 * 1024;
const CHUNK = 10 * 320 * 1024;
/** Ids that stay the same when Outlook moves a message from Drafts to Sent. */
const HEADERS = { prefer: 'IdType="ImmutableId"' };

type Message = {
  id: string;
  conversationId: string;
  internetMessageId?: string;
  isDraft?: boolean;
  parentFolderId?: string;
  subject?: string;
  receivedDateTime?: string;
  from?: { emailAddress?: { address?: string; name?: string } };
  uniqueBody?: { content?: string; contentType?: string };
};
type Page = { value?: Message[]; "@odata.nextLink"?: string };

export type OutlookOptions = ApiOptions & {
  /** The mailbox address, to leave the owner's own mail out of the inbox. */
  email: string;
  maxAttachmentBytes?: number;
};

export class OutlookProvider implements MailProvider {
  private readonly api: Api;

  constructor(private readonly options: OutlookOptions) {
    this.api = new Api(options);
  }

  private async friendly<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw apiUserError("Microsoft", error);
    }
  }

  private get<T>(path: string, headers: Record<string, string> = HEADERS): Promise<T> {
    return this.api.json<T>(path.startsWith("https:") ? path : GRAPH + path, { headers });
  }

  private write(method: string, path: string, body?: unknown) {
    return this.api.call(GRAPH + path, {
      method,
      headers: { ...HEADERS, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  async test(): Promise<string> {
    return this.friendly(async () => {
      const me = await this.get<{ mail?: string; userPrincipalName?: string }>("/me");
      await this.get("/me/mailFolders/inbox?$select=id");
      return me.mail || me.userPrincipalName || this.options.email;
    });
  }

  private async findByHeader(messageId: string): Promise<Message[]> {
    const query = new URLSearchParams({
      $filter: `internetMessageId eq '${messageId.replace(/'/g, "''")}'`,
      $select: "id,conversationId,internetMessageId,isDraft",
    });
    return (await this.get<Page>(`/me/messages?${query}`)).value ?? [];
  }

  private async attach(draftId: string, file: CheckedEmail["files"][number]): Promise<void> {
    const base = `/me/messages/${draftId}/attachments`;
    if (file.content.length <= SMALL_FILE) {
      await this.write("POST", base, {
        "@odata.type": "#microsoft.graph.fileAttachment",
        name: file.filename,
        contentBytes: file.content.toString("base64"),
      });
      return;
    }
    const response = await this.write("POST", `${base}/createUploadSession`, {
      AttachmentItem: { attachmentType: "file", name: file.filename, size: file.content.length },
    });
    const { uploadUrl } = (await response.json()) as { uploadUrl: string };
    const size = file.content.length;
    for (let start = 0; start < size; start += CHUNK) {
      const chunk = file.content.subarray(start, start + CHUNK);
      // The upload address carries its own permission: the token is not sent there.
      const put = await this.options.fetch(uploadUrl, {
        method: "PUT",
        headers: { "content-range": `bytes ${start}-${start + chunk.length - 1}/${size}` },
        body: new Uint8Array(chunk) as RequestInit["body"],
        signal: AbortSignal.timeout(120_000),
      });
      if (!put.ok) throw new Error("Upload failed");
    }
  }

  /** Everything up to the finished draft. Nothing has left until the draft is sent. */
  private async prepare(email: OutgoingEmail, checked: CheckedEmail): Promise<Message> {
    const original = checked.inReplyTo
      ? (await this.findByHeader(checked.inReplyTo)).find((m) => !m.isDraft)
      : undefined;
    const content = {
      subject: checked.subject,
      body: { contentType: "Text", content: checked.body },
      toRecipients: [{ emailAddress: { address: checked.to, ...(checked.toName ? { name: checked.toName } : {}) } }],
      internetMessageId: checked.messageId,
    };
    let id: string | null = null;
    try {
      if (original) {
        const reply = await this.write("POST", `/me/messages/${original.id}/createReply`, {});
        id = ((await reply.json()) as Message).id;
        await this.write("PATCH", `/me/messages/${id}`, content);
      } else {
        id = ((await (await this.write("POST", "/me/messages", content)).json()) as Message).id;
      }
      for (const file of checked.files) await this.attach(id, file);
      return await this.get<Message>(`/me/messages/${id}?$select=id,conversationId,internetMessageId`);
    } catch (error) {
      if (id) await this.write("DELETE", `/me/messages/${id}`).catch(() => {});
      throw error;
    }
  }

  async send(email: OutgoingEmail): Promise<SentEmail> {
    const checked = await checkEmail(email, this.options.maxAttachmentBytes ?? 18 * 1024 * 1024);
    let draft: Message;
    try {
      draft = await this.prepare(email, checked);
    } catch (error) {
      throw apiSendError("Microsoft", apiUserError("Microsoft", error));
    }
    try {
      await this.api.once(`${GRAPH}/me/messages/${draft.id}/send`, { method: "POST", headers: HEADERS });
    } catch (error) {
      throw apiSendError("Microsoft", error);
    }
    return { id: draft.id, threadKey: draft.conversationId, messageId: draft.internetMessageId || checked.messageId };
  }

  private skipped: string[] | null = null;

  private async skippedFolders(): Promise<string[]> {
    if (this.skipped) return this.skipped;
    const ids: string[] = [];
    for (const name of NOT_RECEIVED) ids.push((await this.get<{ id: string }>(`/me/mailFolders/${name}?$select=id`)).id);
    return (this.skipped = ids);
  }

  async listIncoming(days: number): Promise<IncomingRef[]> {
    return this.friendly(async () => {
      const skipped = await this.skippedFolders();
      const since = new Date(Date.now() - days * 86_400_000).toISOString();
      const query = new URLSearchParams({
        $filter: `receivedDateTime ge ${since}`,
        $orderby: "receivedDateTime desc",
        $select: "id,conversationId,from,parentFolderId,isDraft",
        $top: "100",
      });
      let url: string | undefined = `/me/messages?${query}`;
      const refs: IncomingRef[] = [];
      for (let page = 0; url && page < MAX_PAGES; page++) {
        const result: Page = await this.get<Page>(url);
        for (const m of result.value ?? []) {
          if (m.isDraft || skipped.includes(m.parentFolderId ?? "")) continue;
          if (m.from?.emailAddress?.address?.toLowerCase() === this.options.email.toLowerCase()) continue;
          refs.push({ id: m.id, threadKey: m.conversationId, replyToIds: [] });
        }
        const next: string | undefined = result["@odata.nextLink"];
        // The token only ever goes to Graph.
        url = next?.startsWith(`${GRAPH}/`) ? next : undefined;
      }
      return refs;
    });
  }

  async getMessage(id: string): Promise<IncomingEmail> {
    return this.friendly(async () => {
      const item = await this.get<Message>(
        `/me/messages/${encodeURIComponent(id)}?$select=id,conversationId,internetMessageId,from,subject,uniqueBody,receivedDateTime`,
        { prefer: 'IdType="ImmutableId", outlook.body-content-type="text"' },
      );
      let body = item.uniqueBody?.content ?? "";
      if (item.uniqueBody?.contentType === "html") body = htmlToText(body);
      return {
        id: item.id,
        threadKey: item.conversationId,
        messageId: item.internetMessageId ?? "",
        fromEmail: (item.from?.emailAddress?.address ?? "").toLowerCase(),
        fromName: oneLine(item.from?.emailAddress?.name ?? ""),
        subject: oneLine(item.subject ?? ""),
        body: stripQuoted(body).slice(0, 100_000),
        receivedAt: new Date(item.receivedDateTime ?? Date.now()).toISOString(),
      };
    });
  }

  async findByMessageId(messageId: string): Promise<SentEmail | null> {
    return this.friendly(async () => {
      // A draft that was never sent carries the Message-ID too, so drafts don't count.
      const found = (await this.findByHeader(messageId)).find((m) => m.isDraft === false);
      return found ? { id: found.id, threadKey: found.conversationId, messageId: found.internetMessageId ?? messageId } : null;
    });
  }

  async close(): Promise<void> {}
}
