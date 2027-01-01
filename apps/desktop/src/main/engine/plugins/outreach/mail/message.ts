/** Building the email we send, and reading the ones we receive. */
import { readFile, stat } from "node:fs/promises";
import { simpleParser } from "mailparser";
import MailComposer from "nodemailer/lib/mail-composer";
import { SendError, type OutgoingEmail } from "./types";
import { decodeEntities } from "../../../web/entities";

const MESSAGE_ID = /<[^<>\s]+>/g;
const ADDRESS = /^[^\s<>()[\],;:"\\@]+@[^\s<>()[\],;:"\\@]+$/;
const MAX_BODY = 100_000;
/** Second guard on what is scanned at all. */
const MAX_INPUT = 1_000_000;
const MAX_REFERENCES = 100;
const MAX_HEADERS = 64 * 1024;

/** One line without control characters, so a name or subject can never add a header. */
export function oneLine(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim();
}

export function isAddress(value: string): boolean {
  return ADDRESS.test(value) && oneLine(value) === value;
}

export function extractMessageIds(value: string | null | undefined): string[] {
  return value?.match(MESSAGE_ID) ?? [];
}

/** The newest ids of a long header. */
export function lastMessageIds(ids: string[]): string[] {
  // From the end, so that an id's last appearance decides its place.
  return [...new Set(ids.reverse())].slice(0, MAX_REFERENCES).reverse();
}

function isMessageId(value: string): boolean {
  return extractMessageIds(value)[0] === value && oneLine(value) === value;
}

async function readAttachments(email: OutgoingEmail, maxBytes: number) {
  const files: { filename: string; content: Buffer }[] = [];
  let total = 0;
  for (const attachment of email.attachments) {
    const filename = oneLine(attachment.filename) || "file";
    const failed = () => new SendError(`Couldn't read the attached file "${filename}".`, "not_sent");
    const tooBig = () => new SendError("The attached files are too large for this mailbox.", "not_sent");
    const info = await stat(attachment.path).catch(() => null);
    if (!info?.isFile()) throw failed();
    total += info.size;
    if (total > maxBytes) throw tooBig();
    const content = await readFile(attachment.path).catch(() => null);
    if (!content) throw failed();
    files.push({ filename, content });
  }
  return files;
}

export type CheckedEmail = {
  to: string;
  toName: string;
  fromName: string;
  subject: string;
  body: string;
  messageId: string;
  inReplyTo: string | null;
  references: string[];
  files: { filename: string; content: Buffer }[];
};

/** Everything that can stop an email before anything is sent. Throws SendError `not_sent`. */
export async function checkEmail(email: OutgoingEmail, maxAttachmentBytes: number): Promise<CheckedEmail> {
  if (!isAddress(email.to)) throw new SendError("That email address isn't valid.", "not_sent");
  if (!isMessageId(email.messageId)) throw new SendError("This email couldn't be prepared.", "not_sent");
  const inReplyTo = email.replyTo && isMessageId(email.replyTo.messageId) ? email.replyTo.messageId : null;
  const references = [...(email.replyTo?.references ?? []), ...(inReplyTo ? [inReplyTo] : [])].filter(isMessageId);
  return {
    to: email.to,
    toName: oneLine(email.toName ?? ""),
    fromName: oneLine(email.fromName),
    subject: oneLine(email.subject),
    body: email.body.replace(/\r\n?/g, "\n"),
    messageId: email.messageId,
    inReplyTo,
    references: [...new Set(references)],
    files: await readAttachments(email, maxAttachmentBytes),
  };
}

/** The whole email as it travels (CRLF line ends). */
export async function buildMessage(email: CheckedEmail, fromAddress: string): Promise<Buffer> {
  const composer = new MailComposer({
    from: { name: email.fromName, address: fromAddress },
    to: { name: email.toName, address: email.to },
    subject: email.subject,
    messageId: email.messageId,
    date: new Date(),
    inReplyTo: email.inReplyTo ?? undefined,
    references: email.references.length ? email.references : undefined,
    text: email.body,
    attachments: email.files,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  const raw = await composer.compile().build();
  return Buffer.from(raw.toString("latin1").replace(/\r?\n/g, "\r\n"), "latin1");
}

/** Elements whose content is never text the sender wrote. */
const HIDDEN = new Set(["script", "style", "title"]);
const LINE_ENDS = new Set(["/p", "/div", "/li", "/tr", "/h1", "/h2", "/h3", "/h4", "/h5", "/h6", "br"]);

/**
 * HTML to plain text in one pass: the input comes from strangers, so no step may look at the same text
 * again and again. Each quoted block becomes a single ">" line, which keeps answers written between quotes.
 */
export function htmlToText(source: string): string {
  const html = source.slice(0, MAX_INPUT);
  const out: string[] = [];
  let quoted: string[] = [];
  let depth = 0;
  const add = (text: string) => void (depth ? quoted : out).push(text);
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open < 0) break;
    add(html.slice(at, open));
    at = open;
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      at = end < 0 ? html.length : end + 3;
      continue;
    }
    if (!/[a-z/!?]/i.test(html[open + 1] ?? "")) {
      add("<");
      at = open + 1;
      continue;
    }
    const end = html.indexOf(">", open + 1);
    // No tag can close any more: the rest is text.
    if (end < 0) break;
    at = end + 1;
    const tag = /^\/?[a-z0-9]*/i.exec(html.slice(open + 1, open + 16))![0].toLowerCase();
    if (tag === "blockquote") {
      depth++;
    } else if (tag === "/blockquote" && depth) {
      if (--depth === 0) {
        quoted = [];
        out.push("\n>\n");
      }
    } else if (LINE_ENDS.has(tag)) {
      add("\n");
    } else if (HIDDEN.has(tag) && html[end - 1] !== "/") {
      const close = new RegExp(`</${tag}(?![a-z0-9])`, "gi");
      close.lastIndex = at;
      const found = close.exec(html);
      const after = found ? html.indexOf(">", found.index) : -1;
      at = after < 0 ? html.length : after + 1;
    }
  }
  add(html.slice(at));
  // A quote that is never closed may hold the reply itself: keep it.
  if (depth) out.push(quoted.join(""));
  return decodeEntities(out.join("")).replace(/\n{3,}/g, "\n\n").trim();
}

/** The new text of a reply, without the earlier messages quoted under it. */
export function stripQuoted(text: string): string {
  const lines = text.slice(0, MAX_INPUT).split(/\r?\n/);
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (line.startsWith(">")) continue;
    // Gmail wraps a long "On ... wrote:" over two lines.
    const joined = `${line} ${lines[i + 1]?.trim() ?? ""}`.trim();
    const oneLineIntro = /^On .+wrote:$/.test(line);
    if (oneLineIntro || (/^On .*\d/.test(line) && /^On .+wrote:$/.test(joined))) {
      // With ">" quotes after it, the reply may continue between or below them.
      let next = i + (oneLineIntro ? 1 : 2);
      while (next < lines.length && !lines[next]!.trim()) next++;
      if (!lines[next]?.trim().startsWith(">")) break;
      i = next - 1;
      continue;
    }
    if (/^-+\s*Original Message\s*-+$/i.test(line) || /^_{20,}$/.test(line)) break;
    if (/^From: .+/.test(line) && lines.slice(i + 1, i + 4).some((l) => /^\s*(Sent|Date|To|Subject): /.test(l))) break;
    kept.push(lines[i]!);
  }
  return kept.join("\n").trim();
}

export type ParsedEmail = {
  messageId: string;
  fromEmail: string;
  fromName: string;
  subject: string;
  body: string;
  date: Date | null;
};

const read = (raw: Buffer) =>
  simpleParser(raw, { skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true });

/**
 * A message the parser refuses (nested too deeply, too many parts, huge headers) still has to be
 * reported: it keeps who sent it and loses its text.
 */
async function readHeaders(raw: Buffer) {
  const end = raw.indexOf("\r\n\r\n");
  let head = raw.subarray(0, Math.min(end < 0 ? raw.length : end, MAX_HEADERS));
  if (head.length === MAX_HEADERS) head = head.subarray(0, head.lastIndexOf("\n") + 1);
  // Without its Content-Type the parser does not go looking for parts.
  const lines = head.toString("latin1").split(/\r?\n(?![ \t])/);
  const kept = lines.filter((line) => /^(from|subject|message-id|date):/i.test(line)).join("\r\n");
  return read(Buffer.from(`${kept}\r\n\r\n`, "latin1")).catch(() => null);
}

export async function parseEmail(raw: Buffer): Promise<ParsedEmail> {
  const mail = (await read(raw).catch(() => null)) ?? (await readHeaders(raw));
  const from = mail?.from?.value[0];
  const text = mail?.text?.trim() ? mail.text : htmlToText(mail?.html || "");
  return {
    messageId: extractMessageIds(mail?.messageId)[0] ?? "",
    fromEmail: (from?.address ?? "").toLowerCase(),
    fromName: oneLine(from?.name ?? "").slice(0, 200),
    subject: oneLine(mail?.subject ?? "").slice(0, 1000),
    body: stripQuoted(text).slice(0, MAX_BODY),
    date: mail?.date && !Number.isNaN(mail.date.getTime()) ? mail.date : null,
  };
}
