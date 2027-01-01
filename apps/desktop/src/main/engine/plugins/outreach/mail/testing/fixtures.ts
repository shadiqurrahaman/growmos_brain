import type { OutgoingEmail } from "../types";

export const OWNER = "owner@example.test";

export function outgoing(changes: Partial<OutgoingEmail> = {}): OutgoingEmail {
  return {
    to: "lead@example.test",
    toName: "রহিম উদ্দিন",
    fromName: "শাদিক from GrowMos",
    subject: "আপনার ব্যবসার জন্য একটি প্রস্তাব",
    body: "আসসালামু আলাইকুম,\nকেমন আছেন?\n.\nধন্যবাদ",
    attachments: [],
    messageId: "<abc-123@growmos.example.test>",
    replyTo: null,
    ...changes,
  };
}

export function incoming(changes: { from?: string; inReplyTo?: string; messageId?: string; body?: string } = {}): string {
  const inReplyTo = changes.inReplyTo ?? "<abc-123@growmos.example.test>";
  return [
    `From: =?UTF-8?B?${Buffer.from("রহিম উদ্দিন").toString("base64")}?= <${changes.from ?? "Lead@Example.Test"}>`,
    `To: ${OWNER}`,
    `Subject: =?UTF-8?B?${Buffer.from("Re: প্রস্তাব").toString("base64")}?=`,
    `Message-ID: ${changes.messageId ?? "<reply-1@example.test>"}`,
    `In-Reply-To: ${inReplyTo}`,
    "References: <first@example.test>",
    ` ${inReplyTo}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    changes.body ?? "হ্যাঁ, আগ্রহী।\n\nOn Mon, 1 Dec 2026 at 10:00, Owner <owner@example.test> wrote:\n> আগের ইমেইল",
  ].join("\r\n");
}
