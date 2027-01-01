/** The words of a booking and a move (templates, editable before approval), and the one marker for the link. */
import { MEETING_LINK_MARKER } from "@growmos/shared";

/** "Thursday 15 January 2026 at 14:00 GMT+6", in the PC's time zone. */
export function formatTime(value: Date | string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  }).formatToParts(new Date(value));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("weekday")} ${get("day")} ${get("month")} ${get("year")} at ${get("hour")}:${get("minute")} ${get("timeZoneName")}`;
}

export type MeetingTexts = { subject: string; body: string; noticeSubject: string; noticeBody: string };

const INVITE = "You'll also get a calendar invite, which shows the time in your local timezone. ";

/**
 * What comes from outside never carries the marker or a line break. Repeated until nothing changes: taking one out (or
 * joining lines) can leave another.
 */
export function plain(value: string): string {
  let out = value;
  for (;;) {
    const next = out.replace(/\s+/g, " ").replaceAll(MEETING_LINK_MARKER, "");
    if (next === out) return out.trim();
    out = next;
  }
}

export function meetingTexts(input: {
  name: string;
  email: string;
  sender: string;
  minutes: number;
  start: Date | string;
  /** Set for a move. */
  oldStart?: Date | string | null;
  invite: boolean;
}): MeetingTexts {
  const name = plain(input.name);
  const email = plain(input.email);
  const who = name || email;
  const hi = `Hi ${name.split(" ")[0] || "there"},`;
  const time = formatTime(input.start);
  const sign = ["Best,", plain(input.sender)].filter(Boolean).join("\n");
  const link = `Meeting link: ${MEETING_LINK_MARKER}`;
  const close = `${input.invite ? INVITE : ""}If it doesn't suit you, just reply with a better time.`;
  if (!input.oldStart) {
    return {
      subject: "Our call",
      body: [hi, `Great, I've booked a ${input.minutes}-minute call for ${time}.`, link, close, sign].join("\n\n"),
      noticeSubject: `Meeting booked: ${who}`,
      noticeBody: [`Your meeting with ${who} (${email}) is booked.`, `Time: ${time}\n${link}`].join("\n\n"),
    };
  }
  const times = `Old time: ${formatTime(input.oldStart)}\nNew time: ${time}`;
  return {
    subject: "New time for our call",
    body: [hi, `I've moved our ${input.minutes}-minute call.`, times, link, close, sign].join("\n\n"),
    noticeSubject: `Meeting moved: ${who}`,
    noticeBody: [`Your meeting with ${who} (${email}) was moved.`, `${times}\n${link}`].join("\n\n"),
  };
}

export const bookingLinkText = (name: string, link: string, sender: string) =>
  [
    `Hi ${plain(name).split(" ")[0] || "there"},`,
    `Happy to talk. Please pick a time that suits you here:\n${link}`,
    ["Best,", plain(sender)].filter(Boolean).join("\n"),
  ].join("\n\n");

/** The text that is sent: the link where the marker stands. Without a link the marker's line is left out. */
export function withLink(text: string, link: string): string {
  if (link) return text.replaceAll(MEETING_LINK_MARKER, () => link);
  if (!text.includes(MEETING_LINK_MARKER)) return text;
  return text
    .split("\n")
    .filter((line) => !line.includes(MEETING_LINK_MARKER))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
