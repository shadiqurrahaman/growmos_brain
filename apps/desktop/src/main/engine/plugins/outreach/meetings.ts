/**
 * Booking and moving meetings. The owner approves one time, one mailbox and both texts; then three parts run, each
 * done once and tracked on its own: the calendar event, the email to the lead and the notice to the owner. Emails only
 * ever go through the send queue: this module makes the approved drafts and never touches a mailbox.
 */
import { randomUUID } from "node:crypto";
import {
  MEETING_LINK_MARKER,
  type Meeting,
  type MeetingChange,
  type MeetingEdit,
  type MeetingList,
  type MeetingMode,
  type MeetingPart,
  type MeetingPartName,
  type MeetingProposalInput,
  type MeetingSettings,
  type MeetingSettingsInput,
  type MeetingSlot,
} from "@growmos/shared";
import { freeSlots, overlaps, searchSpan, without } from "./calendar/slots";
import { CalendarError, type Busy, type Calendar, type CalendarEvent, type CalendarFactory } from "./calendar/types";
import { tx } from "../../db";
import { UserError } from "../../knowledge";
import type { AccountRow, MailAccounts } from "./accounts";
import { attachmentStamp, checkYear, LIMITS, meetingEmailProblem, meetingUnderWay, outreachActive, parseWhen, text, type OutreachContext } from "./common";
import { leadProblem, threadSubject, type Drafts } from "./drafts";
import type { LeadRow, Leads } from "./leads";
import { bookingLinkText, formatTime, meetingTexts, plain, withLink, type MeetingTexts } from "./meetingText";

const EVERY_MS = 60_000;
const LOOK_UP_EVERY_MS = 10 * 60_000;
const MAX_SLOTS = 100;
const OPEN = "('pending', 'approved', 'sending', 'failed', 'unknown')";
const UNSURE = "The calendar didn't answer clearly. Check again: nothing is repeated blindly.";
const CUT_OFF = "GrowMos closed while booking. It is being checked.";
const NO_CALENDAR = "Sign in again to use the calendar.";
const OFF = "Turn on the Outreach plugin first.";
const PASSED = "That time has already passed. Choose another.";
const DELETED = "This meeting was deleted in your calendar. You can book it again.";
const EVENT_GONE = "The event was deleted in your calendar. Approve again to book it.";
const KEPT = "An event for them is already in your calendar. Approve or drop that proposal first.";
const STAYS = "The event stays in your calendar.";
const BY_HAND = "The calendar's mailbox was removed: this is done without it, your calendar isn't changed.";
const NEED_TEXT = "The emails need a subject and a text.";


const DEFAULTS = {
  mode: "ask" as MeetingMode,
  bookingLink: "",
  calendarAccountId: null as string | null,
  minutes: 30,
  startHour: 10,
  endHour: 18,
  workDays: [1, 2, 3, 4, 5],
  noticeHours: 12,
  daysAhead: 14,
};
type Settings = typeof DEFAULTS;

type MeetingRow = {
  id: string;
  lead_id: string;
  status: "booked" | "gone";
  start_at: string;
  end_at: string;
  link: string;
  account_id: string | null;
  event_id: string | null;
  created_at: string;
  updated_at: string;
};

type ChangeRow = {
  id: string;
  lead_id: string;
  meeting_id: string | null;
  kind: "book" | "move";
  status: "proposed" | "approved" | "rejected";
  revision: number;
  created_by: "you" | "agent" | "reply";
  start_at: string;
  end_at: string;
  old_start: string | null;
  old_end: string | null;
  calendar_id: string | null;
  event_ref: string;
  event_link: string;
  account_id: string;
  account_email: string;
  sender_name: string;
  to_email: string;
  to_name: string;
  typed_link: string;
  link_expected: number;
  subject: string;
  body: string;
  notice_subject: string;
  notice_body: string;
  clash: number;
  note: string | null;
  options: string;
  /** The newest message of theirs that was stored when the owner approved. */
  seen_message: number;
  incoming_message_id: string | null;
  cal_state: "none" | "todo" | "doing" | "done" | "failed" | "unknown";
  /** 1 once a calendar write was tried: it is looked up before anything is tried again. */
  attempted: number;
  event_id: string | null;
  error: string | null;
  lead_draft_id: string | null;
  notice_draft_id: string | null;
  decided_at: string | null;
  created_at: string;
  updated_at: string;
};

/** Everything a proposal holds, checked. */
export type Prepared = MeetingTexts & {
  leadId: string;
  meetingId: string | null;
  kind: "book" | "move";
  start: Date;
  end: Date;
  oldStart: string | null;
  oldEnd: string | null;
  calendarId: string | null;
  accountId: string;
  accountEmail: string;
  senderName: string;
  toEmail: string;
  toName: string;
  link: string;
  linkExpected: boolean;
  subjectFixed: boolean;
  clash: boolean;
  note: string | null;
  options: MeetingSlot[];
  incomingMessageId: string | null;
};

/** What a reply that asks for a meeting leads to. */
export type ReplyPlan =
  | { kind: "proposal"; commit: () => void }
  | { kind: "link"; body: string }
  | { kind: "answer"; note: string | null };

const minute = (d: Date | string) => Math.floor(new Date(d).getTime() / 60_000);

/** An https link of the owner's, or "". */
export function cleanLink(value: unknown): string {
  const s = typeof value === "string" ? value.trim() : "";
  if (!s) return "";
  let ok = s.length <= 500 && !/[\s<>"'\\]/.test(s);
  try {
    ok &&= new URL(s).protocol === "https:";
  } catch {
    ok = false;
  }
  if (!ok) throw new UserError("Enter a link that starts with https://");
  return s;
}

function startTime(value: unknown): Date {
  const when = parseWhen(value);
  if (!when) throw new UserError("Choose a date and time.");
  return checkYear(when, String(value).slice(0, 40));
}

export class Meetings {
  /** Called when emails were queued. */
  onQueued: () => void = () => {};
  /** Looks an unknown email up in its mailbox, and tries a failed one again (the send queue's ways). */
  checkEmail: (draftId: string) => Promise<unknown> = async () => {};
  retryEmail: (draftId: string, revision: number, accountId: string | null) => void = () => {};
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastLookUp = -Infinity;
  /** One thing at a time per change. */
  private queued = new Map<string, Promise<unknown>>();
  /** Changes whose calendar is being talked to. */
  private busyWith = new Set<string>();
  /** Busy times last read, for the cards of the agent tools (which are planned without waiting). */
  private seen = new Map<string, Busy[]>();

  constructor(
    private ctx: OutreachContext,
    private accounts: MailAccounts,
    private leads: Leads,
    private drafts: Drafts,
    private factory: CalendarFactory | undefined,
  ) {}

  // ── Settings ──────────────────────────────────────────────────────────

  private stored(): Settings {
    const row = this.ctx.db.prepare("SELECT value FROM meta WHERE key = 'outreach_meetings'").get() as { value: string } | undefined;
    try {
      return { ...DEFAULTS, ...(row ? (JSON.parse(row.value) as Partial<Settings>) : {}) };
    } catch {
      return { ...DEFAULTS };
    }
  }

  settings(): MeetingSettings {
    const s = this.stored();
    return { ...s, calendarProblem: s.calendarAccountId || s.mode === "calendar" ? this.calendarProblem(s.calendarAccountId) : null };
  }

  setSettings(input: MeetingSettingsInput): MeetingSettings {
    const next: Settings = { ...this.stored() };
    const whole = (v: unknown, min: number, max: number, message: string) => {
      if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new UserError(message);
      return v;
    };
    if (input?.mode !== undefined) {
      if (!["ask", "link", "calendar"].includes(input.mode)) throw new UserError("Choose how meetings are handled.");
      next.mode = input.mode;
    }
    if (input?.bookingLink !== undefined) next.bookingLink = cleanLink(input.bookingLink);
    if (input?.calendarAccountId !== undefined) next.calendarAccountId = input.calendarAccountId || null;
    if (input?.minutes !== undefined) next.minutes = whole(input.minutes, 15, 240, "A meeting takes 15 to 240 minutes.");
    if (input?.startHour !== undefined) next.startHour = whole(input.startHour, 0, 23, "Choose a start hour from 0 to 23.");
    if (input?.endHour !== undefined) next.endHour = whole(input.endHour, 1, 24, "Choose an end hour from 1 to 24.");
    if (input?.noticeHours !== undefined) next.noticeHours = whole(input.noticeHours, 0, 336, "Choose 0 to 336 hours of notice.");
    if (input?.daysAhead !== undefined) next.daysAhead = whole(input.daysAhead, 1, 90, "Choose 1 to 90 days ahead.");
    if (input?.workDays !== undefined) {
      const days = Array.isArray(input.workDays) ? [...new Set(input.workDays)] : [];
      if (!days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new UserError("Choose at least one working day.");
      next.workDays = days.sort();
    }
    if ((next.endHour - next.startHour) * 60 < next.minutes) throw new UserError("The working day is shorter than one meeting.");
    if (next.mode === "link" && !next.bookingLink) throw new UserError("Add your booking link first.");
    // A calendar that can't be used is refused when it is chosen, not when other values change.
    if (next.mode === "calendar" && (input.mode !== undefined || input.calendarAccountId !== undefined)) {
      const problem = this.calendarProblem(next.calendarAccountId);
      if (problem) throw new UserError(problem);
    }
    this.ctx.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('outreach_meetings', ?)").run(JSON.stringify(next));
    this.ctx.changed();
    return this.settings();
  }

  private calendarProblem(accountId: string | null): string | null {
    if (!accountId) return "Choose the mailbox whose calendar is used.";
    const account = this.accounts.row(accountId);
    if (!account) return "The calendar's mailbox was removed.";
    return this.factory && this.accounts.hasCalendar(account) ? null : NO_CALENDAR;
  }

  private calendar(accountId: string): Calendar {
    const problem = this.calendarProblem(accountId);
    if (problem) throw new UserError(problem);
    return this.accounts.calendar(this.accounts.row(accountId)!, this.factory!);
  }

  private async readBusy(accountId: string, from: Date, to: Date): Promise<Busy[]> {
    const busy = await this.calendar(accountId).busy(from, to);
    this.seen.set(accountId, busy);
    return busy;
  }

  // ── Free times ────────────────────────────────────────────────────────

  /** Meetings and bookings on their way that GrowMos knows of itself. */
  private ownBusy(except: { change?: string; meeting?: string | null } = {}): Busy[] {
    const rows = this.ctx.db
      .prepare(
        `SELECT start_at AS s, end_at AS e FROM meetings WHERE status = 'booked' AND end_at > ? AND id IS NOT ?
         UNION ALL SELECT start_at, end_at FROM meeting_changes WHERE status = 'approved' AND lead_draft_id IS NULL AND id IS NOT ?`,
      )
      .all(this.iso(), except.meeting ?? null, except.change ?? null) as { s: string; e: string }[];
    return rows.map((r) => ({ start: new Date(r.s), end: new Date(r.e) }));
  }

  /** The meeting of this lead that is not over. */
  private coming(leadId: string): MeetingRow | undefined {
    return this.ctx.db
      .prepare("SELECT * FROM meetings WHERE lead_id = ? AND status = 'booked' AND end_at > ? ORDER BY start_at LIMIT 1")
      .get(leadId, this.iso()) as MeetingRow | undefined;
  }

  private meetingRow(id: string | null): MeetingRow | undefined {
    return id ? (this.ctx.db.prepare("SELECT * FROM meetings WHERE id = ?").get(id) as MeetingRow | undefined) : undefined;
  }

  /** The calendar a booking (or the move of this meeting) uses, or null. */
  private calendarFor(meeting: MeetingRow | undefined): string | null {
    const id = this.calendarWanted(meeting);
    return id && this.accounts.row(id) ? id : null;
  }

  private calendarWanted(meeting: MeetingRow | undefined): string | null {
    if (meeting) return meeting.event_id ? meeting.account_id : null;
    const s = this.stored();
    return s.mode === "calendar" ? s.calendarAccountId : null;
  }

  private lengthOf = (meeting: MeetingRow | undefined) =>
    meeting ? Date.parse(meeting.end_at) - Date.parse(meeting.start_at) : this.stored().minutes * 60_000;

  async slots(leadId?: string): Promise<MeetingSlot[]> {
    const meeting = leadId ? this.coming(leadId) : undefined;
    const hours = { ...this.stored(), minutes: Math.round(this.lengthOf(meeting) / 60_000) };
    const calendarId = this.calendarFor(meeting);
    let busy = calendarId ? await this.readBusy(calendarId, ...searchSpan(hours, this.ctx.now())) : [];
    if (meeting) busy = without(busy, { start: new Date(meeting.start_at), end: new Date(meeting.end_at) });
    return freeSlots(hours, [...busy, ...this.ownBusy({ meeting: meeting?.id })], this.ctx.now())
      .filter((x) => !meeting || minute(x.start) !== minute(meeting.start_at))
      .slice(0, MAX_SLOTS)
      .map((x) => ({ start: x.start.toISOString(), end: x.end.toISOString() }));
  }

  /** Reads the busy times of the calendar this lead's meeting would use, so a card can show a clash. */
  async refresh(leadId: string): Promise<void> {
    const calendarId = this.calendarFor(this.coming(leadId));
    if (calendarId) await this.readBusy(calendarId, ...searchSpan(this.stored(), this.ctx.now())).catch(() => {});
  }

  /** The coming meeting of a lead, for the agent tools. */
  comingFor(leadId: string): { id: string; start: string } | null {
    const m = this.coming(leadId);
    return m ? { id: m.id, start: m.start_at } : null;
  }

  leadOf(meetingId: string): string | null {
    return this.meetingRow(meetingId)?.lead_id ?? null;
  }

  // ── A proposal ────────────────────────────────────────────────────────

  /** Checks a booking or move and writes its texts. Stores nothing and waits for nothing. */
  prepare(
    input: MeetingProposalInput & { meetingId?: string },
    opts: { busy?: Busy[]; note?: string | null; options?: MeetingSlot[]; incomingMessageId?: string } = {},
  ): Prepared {
    if (!outreachActive(this.ctx.db)) throw new UserError(OFF);
    const lead = this.leads.require(input.leadId);
    const problem = leadProblem(this.ctx.db, lead, "meeting");
    if (problem) throw new UserError(problem);
    if (meetingUnderWay(this.ctx.db, lead.id)) throw new UserError("A meeting for this lead is still being booked. Finish or drop that first.");
    if (this.ctx.db.prepare("SELECT 1 FROM meeting_changes WHERE lead_id = ? AND status = 'proposed' AND event_id IS NOT NULL").get(lead.id)) {
      throw new UserError(KEPT);
    }
    const meeting = input.meetingId ? this.meetingRow(input.meetingId) : this.coming(lead.id);
    if (input.meetingId && (!meeting || meeting.lead_id !== lead.id || meeting.status !== "booked")) throw new UserError("That meeting is not there any more.");

    const start = startTime(input.start);
    if (start.getTime() <= this.ctx.now().getTime()) throw new UserError(PASSED);
    if (meeting && minute(meeting.start_at) === minute(start)) throw new UserError("That is the time it already has.");
    const length = this.lengthOf(meeting);
    const end = new Date(start.getTime() + length);

    const chosen = input.accountId || lead.account_id;
    const account = chosen ? this.accounts.row(chosen) : this.accounts.defaultRow();
    if (!account || account.status !== "ok") throw new UserError(input.accountId ? "That mail account isn't connected." : "Connect a mail account first.");
    const calendarId = this.calendarFor(meeting);
    if (calendarId) {
      const why = this.calendarProblem(calendarId);
      if (why) throw new UserError(why);
    }
    const link = cleanLink(input.link);
    let busy = opts.busy ?? (calendarId ? this.seen.get(calendarId) : undefined) ?? [];
    if (meeting) busy = without(busy, { start: new Date(meeting.start_at), end: new Date(meeting.end_at) });

    const texts = meetingTexts({
      name: lead.name,
      email: lead.email,
      sender: account.sender_name,
      minutes: Math.round(length / 60_000),
      start,
      oldStart: meeting?.start_at,
      invite: Boolean(calendarId),
    });
    const subjectFixed = Boolean(lead.last_outbound_at && lead.subject);
    const byHand = !calendarId && this.calendarWanted(meeting) !== null;
    return {
      ...texts,
      // The marker in a lead's own data is never replaced.
      subject: subjectFixed ? plain(threadSubject(lead.subject!)) : texts.subject,
      subjectFixed,
      leadId: lead.id,
      meetingId: meeting?.id ?? null,
      kind: meeting ? "move" : "book",
      start,
      end,
      oldStart: meeting?.start_at ?? null,
      oldEnd: meeting?.end_at ?? null,
      calendarId,
      accountId: account.id,
      accountEmail: account.email,
      senderName: account.sender_name,
      toEmail: lead.email,
      toName: lead.name,
      link,
      linkExpected: this.expectsLink(link, meeting, calendarId),
      clash: overlaps(start, end, [...busy, ...this.ownBusy({ meeting: meeting?.id })]),
      note: [byHand ? BY_HAND : null, opts.note].filter(Boolean).join(" ") || null,
      options: opts.options ?? [],
      incomingMessageId: opts.incomingMessageId ?? null,
    };
  }

  private expectsLink(typed: string, meeting: MeetingRow | undefined, calendarId: string | null): boolean {
    if (typed) return true;
    if (meeting) return meeting.link !== "";
    return Boolean(calendarId) && !this.ctx.db.prepare("SELECT 1 FROM meta WHERE key = ?").get(`outreach_no_online:${calendarId}`);
  }

  /** Stores a proposal; an open one of the same lead is replaced. Nothing leaves. */
  commit(p: Prepared, createdBy: ChangeRow["created_by"]): MeetingChange {
    const id = randomUUID();
    const at = this.iso();
    const row = {
      id,
      lead_id: p.leadId,
      meeting_id: p.meetingId,
      kind: p.kind,
      created_by: createdBy,
      start_at: p.start.toISOString(),
      end_at: p.end.toISOString(),
      old_start: p.oldStart,
      old_end: p.oldEnd,
      calendar_id: p.calendarId,
      event_ref: randomUUID(),
      account_id: p.accountId,
      account_email: p.accountEmail,
      sender_name: p.senderName,
      to_email: p.toEmail,
      to_name: p.toName,
      typed_link: p.link,
      link_expected: p.linkExpected ? 1 : 0,
      subject: text(p.subject, LIMITS.subject),
      body: text(p.body, LIMITS.body),
      notice_subject: text(p.noticeSubject, LIMITS.subject),
      notice_body: text(p.noticeBody, LIMITS.body),
      clash: p.clash ? 1 : 0,
      note: p.note,
      options: JSON.stringify(p.options),
      incoming_message_id: p.incomingMessageId,
      created_at: at,
      updated_at: at,
    };
    const columns = Object.keys(row) as (keyof typeof row)[];
    tx(this.ctx.db, () => {
      this.drop(p.leadId);
      this.ctx.db
        .prepare(`INSERT INTO meeting_changes (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
        .run(...columns.map((c) => row[c]));
    });
    this.ctx.changed();
    return this.get(id)!;
  }

  private drop(leadId: string, except = "") {
    this.ctx.db
      .prepare(
        "UPDATE meeting_changes SET status = 'rejected', error = 'Replaced by a newer proposal.', updated_at = ? WHERE lead_id = ? AND status = 'proposed' AND id != ?",
      )
      .run(this.iso(), leadId, except);
  }

  /**
   * Reads the calendar first: busy times, and for a move the event itself (the calendar is the truth about its time).
   * Without a start the first free time is taken.
   */
  async propose(input: MeetingProposalInput & { meetingId?: string }): Promise<MeetingChange> {
    if (!outreachActive(this.ctx.db)) throw new UserError(OFF);
    const lead = this.leads.require(input?.leadId);
    let meeting = input.meetingId ? this.meetingRow(input.meetingId) : this.coming(lead.id);
    let note: string | null = null;
    let busy: Busy[] | undefined;
    const calendarId = this.calendarFor(meeting);
    if (calendarId && meeting?.event_id) {
      const event = await this.calendar(calendarId).get(meeting.event_id);
      if (!event) {
        this.gone(meeting);
        this.ctx.changed();
        throw new UserError(DELETED);
      }
      if (differs(event, meeting)) {
        this.moved(meeting, event);
        meeting = this.meetingRow(meeting.id)!;
        note = `The time was changed in your calendar. It is now ${formatTime(meeting.start_at)}.`;
      }
    }
    let start = input.start;
    if (!start) {
      start = (await this.slots(lead.id))[0]?.start;
      if (!start) throw new UserError("No free time was found. Type a time.");
    }
    if (calendarId) {
      const from = startTime(start);
      if (from.getTime() > this.ctx.now().getTime()) busy = await this.readBusy(calendarId, from, new Date(from.getTime() + this.lengthOf(meeting)));
    }
    return this.commit(this.prepare({ ...input, start }, { busy, note }), "you");
  }

  move(input: Omit<MeetingProposalInput, "leadId"> & { meetingId: string }): Promise<MeetingChange> {
    const meeting = this.meetingRow(input?.meetingId);
    if (!meeting || meeting.status !== "booked") return Promise.reject(new UserError("That meeting is not there any more."));
    return this.propose({ ...input, leadId: meeting.lead_id });
  }

  async update(input: MeetingEdit): Promise<MeetingChange> {
    const seen = this.proposed(input.id, input.revision);
    const start = input.start === undefined ? new Date(seen.start_at) : startTime(input.start);
    const newTime = minute(start) !== minute(seen.start_at);
    if (newTime && seen.event_id) throw new UserError(`It is already in your calendar on ${formatTime(seen.start_at)}. Approve that time, or drop this.`);
    if (newTime && start.getTime() <= this.ctx.now().getTime()) throw new UserError(PASSED);
    const end = new Date(start.getTime() + Date.parse(seen.end_at) - Date.parse(seen.start_at));
    const meeting = this.meetingRow(seen.meeting_id);
    let clash = seen.clash === 1;
    if (newTime) {
      let busy = seen.calendar_id ? await this.readBusy(seen.calendar_id, start, end) : [];
      if (meeting) busy = without(busy, { start: new Date(meeting.start_at), end: new Date(meeting.end_at) });
      clash = overlaps(start, end, [...busy, ...this.ownBusy({ meeting: meeting?.id })]);
    }
    // Checked again: reading the calendar took time.
    const row = this.proposed(input.id, input.revision);
    const account = input.accountId === undefined ? undefined : this.accounts.row(input.accountId);
    if (input.accountId !== undefined && account?.status !== "ok") throw new UserError("That mail account isn't connected.");
    const link = input.link === undefined ? row.typed_link : cleanLink(input.link);
    const lead = this.leads.require(row.lead_id);
    // The time in the texts follows the chosen one.
    const retimed = (given: string | undefined, current: string, max: number) => {
      const value = given === undefined ? current : text(given, max);
      const out = newTime ? value.replaceAll(formatTime(row.start_at), formatTime(start)) : value;
      if (!out) throw new UserError("The emails need a subject and a text.");
      return out;
    };
    const fixed = Boolean(lead.last_outbound_at && lead.subject);
    const next = {
      start_at: newTime ? start.toISOString() : row.start_at,
      end_at: newTime ? end.toISOString() : row.end_at,
      account_id: account?.id ?? row.account_id,
      account_email: account?.email ?? row.account_email,
      sender_name: account?.sender_name ?? row.sender_name,
      typed_link: link,
      link_expected: link !== row.typed_link ? (this.expectsLink(link, meeting, row.calendar_id) ? 1 : 0) : row.link_expected,
      subject: retimed(fixed ? undefined : input.subject, row.subject, LIMITS.subject),
      body: retimed(input.body, row.body, LIMITS.body),
      notice_subject: retimed(input.noticeSubject, row.notice_subject, LIMITS.subject),
      notice_body: retimed(input.noticeBody, row.notice_body, LIMITS.body),
    };
    const keys = Object.keys(next) as (keyof typeof next)[];
    if (keys.every((k) => next[k] === row[k])) return this.get(row.id)!;
    this.ctx.db
      .prepare(
        `UPDATE meeting_changes SET ${keys.map((k) => `${k} = ?`).join(", ")}, clash = ?, error = NULL, revision = revision + 1, updated_at = ?
         WHERE id = ? AND revision = ? AND status = 'proposed'`,
      )
      .run(...keys.map((k) => next[k]), clash ? 1 : 0, this.iso(), row.id, row.revision);
    this.ctx.changed();
    return this.get(row.id)!;
  }

  // ── Approve, reject, retry ────────────────────────────────────────────

  /** Why an approval (or going on with one) is no longer right, or null. */
  private stale(row: ChangeRow): string | null {
    if (!outreachActive(this.ctx.db)) return OFF;
    const lead = this.leads.require(row.lead_id);
    const problem = leadProblem(this.ctx.db, lead, "meeting");
    if (problem) return problem;
    if (lead.email !== row.to_email) return "The address changed. Prepare the meeting again.";
    if (this.accounts.row(row.account_id)?.status !== "ok") return "The mailbox isn't connected.";
    if (Date.parse(row.start_at) <= this.ctx.now().getTime()) return PASSED;
    const has = (sql: string, ...args: string[]) => Boolean(this.ctx.db.prepare(sql).get(...args));
    if (has("SELECT 1 FROM meeting_changes WHERE lead_id = ? AND id != ? AND status = 'approved' AND lead_draft_id IS NULL", row.lead_id, row.id)) {
      return "Another booking for this lead is not finished.";
    }
    if (has(`SELECT 1 FROM email_drafts WHERE lead_id = ? AND meeting_change_id IS NOT NULL AND meeting_change_id != ? AND status IN ${OPEN}`, row.lead_id, row.id)) {
      return "The emails of the last booking haven't gone yet. Send or skip them first.";
    }
    if (has("SELECT 1 FROM email_drafts WHERE lead_id = ? AND to_owner = 0 AND status IN ('sending', 'unknown')", row.lead_id)) {
      return "An email to this lead may be on its way. Settle it first.";
    }
    if (row.kind === "book" && this.coming(row.lead_id)) return "They already have a meeting. Move it instead.";
    if (row.kind === "move" && this.meetingRow(row.meeting_id)?.status !== "booked") return "That meeting is not there any more.";
    return row.calendar_id ? this.calendarProblem(row.calendar_id) : null;
  }

  /** GrowMos booked something else for that time since the owner saw the proposal. */
  private takenByUs(row: ChangeRow): boolean {
    return !row.clash && overlaps(new Date(row.start_at), new Date(row.end_at), this.ownBusy({ change: row.id, meeting: row.meeting_id }));
  }

  private taken = (row: ChangeRow) => `${formatTime(row.start_at)} was taken in the meantime. Choose another time, or approve again to use it anyway.`;

  /** The owner's approval of exactly this revision. Stores it; `run` does the rest. */
  accept(id: string, revision: number) {
    let taken = "";
    tx(this.ctx.db, () => {
      const row = this.proposed(id, revision);
      const problem = this.stale(row);
      if (problem) throw new UserError(problem);
      if (this.takenByUs(row)) {
        // Stored, so approving what is then on screen uses the time anyway.
        taken = this.taken(row);
        this.ctx.db
          .prepare("UPDATE meeting_changes SET clash = 1, error = ?, revision = revision + 1, updated_at = ? WHERE id = ?")
          .run(taken, this.iso(), id);
        return;
      }
      // Also without its link line, neither email may be empty.
      if ([row.subject, row.body, row.notice_subject, row.notice_body].some((t) => !withLink(t, "").trim())) throw new UserError(NEED_TEXT);
      const at = this.iso();
      const { n } = this.ctx.db.prepare("SELECT coalesce(max(rowid), 0) AS n FROM lead_messages WHERE lead_id = ?").get(row.lead_id) as { n: number };
      this.ctx.db
        .prepare(
          `UPDATE meeting_changes SET status = 'approved', cal_state = ?, sender_name = ?, seen_message = ?, error = NULL, decided_at = ?, updated_at = ?
           WHERE id = ? AND status = 'proposed' AND revision = ?`,
        )
        .run(row.calendar_id ? "todo" : "none", this.accounts.row(row.account_id)!.sender_name, n, at, at, id, revision);
    });
    this.ctx.changed();
    if (taken) throw new UserError(taken);
  }

  /** The one approval: calendar first, then both emails. */
  async approve(id: string, revision: number): Promise<MeetingChange> {
    this.accept(id, revision);
    await this.run(id);
    const after = this.get(id)!;
    // Sent back: nothing was done, and the owner has to look again.
    if (after.status === "proposed") throw new UserError(after.error ?? "Check it again.");
    return after;
  }

  async reject(id: string): Promise<MeetingChange> {
    let row = this.row(id);
    if (row.status === "rejected") return this.get(id)!;
    if (row.status === "approved") {
      const stillOpen = () => {
        row = this.row(id);
        if (row.lead_draft_id || row.cal_state === "done") throw new UserError("It is already booked. Move it instead.");
        if (this.busyWith.has(id)) throw new UserError("It is being booked right now. Wait a moment.");
      };
      stillOpen();
      if (row.attempted && row.calendar_id && this.accounts.row(row.calendar_id)) {
        const found = await this.once(id, async () => {
          try {
            return await this.lookUp(this.row(id));
          } catch (err) {
            // A definite failure can be dropped even when the calendar can't be read now.
            if (this.row(id).cal_state === "failed") return null;
            throw err;
          }
        });
        if (found) {
          this.booked(id, found);
          throw new UserError(
            this.row(id).status === "proposed" ? this.row(id).error! : "It is in your calendar after all, so the emails are being sent.",
          );
        }
        stillOpen();
      }
    }
    this.ctx.db
      .prepare(
        `UPDATE meeting_changes SET status = 'rejected', error = CASE WHEN status = 'proposed' AND event_id IS NOT NULL THEN ? ELSE error END,
           updated_at = ? WHERE id = ? AND status != 'rejected'`,
      )
      .run(STAYS, this.iso(), id);
    this.ctx.changed();
    return this.get(id)!;
  }

  /** For an email: `revision` and `accountId` are those of the email the owner saw. */
  async retry(id: string, part: MeetingPartName, revision?: number, accountId?: string | null): Promise<MeetingChange> {
    const row = this.row(id);
    if (row.status !== "approved") throw new UserError("This wasn't approved.");
    if (part === "calendar") {
      if (row.cal_state !== "failed" && row.cal_state !== "unknown") throw new UserError("The calendar part doesn't need a retry.");
      await this.run(id);
    } else {
      this.retryMail(row, part === "lead" ? "lead" : "owner", revision, accountId);
    }
    return this.get(id)!;
  }

  private retryMail(row: ChangeRow, part: "lead" | "owner", revision: number | undefined, accountId: string | null | undefined) {
    const column = part === "lead" ? "lead_draft_id" : "notice_draft_id";
    const draft = this.drafts.row(row[column] ?? "");
    if (!draft) throw new UserError("The email isn't ready yet.");
    if (draft.revision !== revision) throw new UserError("This email changed since you saw it. Check it again.");
    const stale = meetingEmailProblem(this.ctx.db, draft, this.ctx.now(), "again");
    if (stale) throw new UserError(stale);
    if (draft.status === "failed") return this.retryEmail(draft.id, revision, accountId ?? null);
    if (draft.status === "pending") throw new UserError("This email waits for your approval.");
    if (draft.status === "unknown") throw new UserError("Check the mailbox first.");
    if (draft.status !== "cancelled" && draft.status !== "skipped") throw new UserError("There is nothing to retry.");
    if (!outreachActive(this.ctx.db)) throw new UserError(OFF);
    const problem = part === "lead" ? leadProblem(this.ctx.db, this.leads.require(row.lead_id), "meeting") : null;
    if (problem) throw new UserError(problem);
    const account = this.accounts.row(draft.account_id ?? row.account_id);
    if (account?.status !== "ok") throw new UserError("The mailbox isn't connected.");
    if (account.id !== accountId) throw new UserError("The mailbox changed. Check it and try again.");
    tx(this.ctx.db, () => {
      if (part === "lead" && this.ctx.db.prepare(`SELECT 1 FROM email_drafts WHERE lead_id = ? AND to_owner = 0 AND status IN ${OPEN}`).get(row.lead_id)) {
        throw new UserError("There is already an email waiting for this lead.");
      }
      const id = this.insertDraft(row, part, {
        to: part === "lead" ? draft.to_email : account.email,
        toName: draft.to_name,
        subject: draft.subject,
        body: draft.body,
        accountId: account.id,
        status: "approved",
        error: null,
        // An earlier try may have left: the queue looks for it first.
        unsure: draft.unsure_message_id,
      });
      this.ctx.db.prepare(`UPDATE meeting_changes SET ${column} = ?, updated_at = ? WHERE id = ?`).run(id, this.iso(), row.id);
    });
    this.ctx.changed();
    this.onQueued();
  }

  /** Looks, and changes nothing outside. */
  async checkUnknown(id: string, part: MeetingPartName): Promise<MeetingChange> {
    const row = this.row(id);
    if (part === "calendar") {
      if (row.cal_state !== "unknown" || row.status !== "approved") throw new UserError("The calendar part isn't in doubt.");
      await this.once(id, async () => {
        if (this.row(id).cal_state !== "unknown") return;
        const found = await this.lookUp(this.row(id));
        if (found) this.booked(id, found);
      });
    } else {
      const draftId = part === "lead" ? row.lead_draft_id : row.notice_draft_id;
      if (!draftId) throw new UserError("The email isn't ready yet.");
      await this.checkEmail(draftId);
    }
    this.ctx.changed();
    return this.get(id)!;
  }

  // ── Doing it ──────────────────────────────────────────────────────────

  /** Call once at start-up, before the send queue: a calendar call cut off by a quit may have gone through. */
  start() {
    this.ctx.db
      .prepare("UPDATE meeting_changes SET cal_state = 'unknown', error = ?, updated_at = ? WHERE cal_state = 'doing'")
      .run(CUT_OFF, this.iso());
    this.timer = setInterval(() => this.kick(), EVERY_MS);
    this.timer.unref?.();
    this.kick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private kick() {
    this.tick().catch((err) => console.error("[outreach] meeting round failed", err instanceof Error ? err.name : ""));
  }

  /** Goes on with what was approved and not finished. Failed ones wait for the owner. */
  async tick(): Promise<void> {
    const look = this.ctx.elapsed() - this.lastLookUp >= LOOK_UP_EVERY_MS;
    if (look) this.lastLookUp = this.ctx.elapsed();
    const rows = this.ctx.db
      .prepare("SELECT id, cal_state FROM meeting_changes WHERE status = 'approved' AND lead_draft_id IS NULL ORDER BY decided_at, rowid")
      .all() as { id: string; cal_state: ChangeRow["cal_state"] }[];
    for (const r of rows) {
      if (r.cal_state === "todo" || r.cal_state === "none" || r.cal_state === "done") await this.run(r.id);
      else if (r.cal_state === "unknown" && look && outreachActive(this.ctx.db)) {
        await this.checkUnknown(r.id, "calendar").catch(() => {});
      }
    }
  }

  private once<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.queued.get(id) ?? Promise.resolve()).then(fn);
    const settled = run.catch(() => {});
    this.queued.set(id, settled);
    void settled.then(() => {
      if (this.queued.get(id) === settled) this.queued.delete(id);
    });
    return run;
  }

  /** Does what is left of an approved change. */
  run(id: string): Promise<void> {
    return this.once(id, async () => {
      this.busyWith.add(id);
      try {
        await this.proceed(id);
      } finally {
        this.busyWith.delete(id);
        this.ctx.changed();
      }
    });
  }

  /** The change, while it is approved and its emails are not queued. */
  private open(id: string): ChangeRow | null {
    const row = this.row(id);
    return row.status === "approved" && !row.lead_draft_id ? row : null;
  }

  /** What an earlier write made, if it did go through. */
  private async lookUp(row: ChangeRow): Promise<CalendarEvent | null> {
    const calendar = this.calendar(row.calendar_id!);
    if (row.kind === "move") {
      const event = await calendar.get(this.meetingRow(row.meeting_id)!.event_id!);
      return event && minute(event.start) === minute(row.start_at) ? event : null;
    }
    return calendar.find(row.event_ref, new Date(row.start_at), new Date(row.end_at));
  }

  private async proceed(id: string): Promise<void> {
    await null; // so a caller inside a transaction has finished it
    let row = this.open(id);
    if (!row) return;
    if (row.cal_state === "none" || row.cal_state === "done") return this.queue(id);
    let calendar: Calendar;
    try {
      calendar = this.calendar(row.calendar_id!);
      if (row.attempted) {
        const found = await this.lookUp(row);
        if (!this.open(id)) return;
        if (found) return this.booked(id, found);
      }
    } catch (err) {
      return this.notDone(id, err);
    }
    row = this.open(id);
    if (!row) return;
    let problem = this.stale(row);
    if (problem) return this.sendBack(id, problem);
    try {
      const meeting = this.meetingRow(row.meeting_id);
      if (row.kind === "move") {
        const event = await calendar.get(meeting!.event_id!);
        if (!this.open(id)) return;
        if (!event) return this.bookAgain(id);
        if (minute(event.start) === minute(row.start_at)) return this.booked(id, event);
        if (differs(event, { start_at: row.old_start!, end_at: row.old_end! })) return this.changedInCalendar(id, event);
      }
      const [start, end] = [new Date(row.start_at), new Date(row.end_at)];
      let busy = await calendar.busy(start, end);
      if (meeting) busy = without(busy, { start: new Date(meeting.start_at), end: new Date(meeting.end_at) });
      if (!row.clash && overlaps(start, end, busy)) return this.sendBack(id, this.taken(row), true);
    } catch (err) {
      return this.notDone(id, err);
    }
    // The last look before writing: reading the calendar took time.
    row = this.open(id);
    if (!row) return;
    problem = this.stale(row);
    if (problem) return this.sendBack(id, problem);
    if (this.takenByUs(row)) return this.sendBack(id, this.taken(row), true);

    this.ctx.db
      .prepare("UPDATE meeting_changes SET cal_state = 'doing', attempted = 1, error = NULL, updated_at = ? WHERE id = ? AND status = 'approved'")
      .run(this.iso(), id);
    this.ctx.changed();
    let event: CalendarEvent;
    try {
      const [start, end] = [new Date(row.start_at), new Date(row.end_at)];
      if (row.kind === "move") event = await calendar.move(this.meetingRow(row.meeting_id)!.event_id!, start, end);
      else {
        const lead = this.leads.require(row.lead_id);
        event = await calendar.create({
          ref: row.event_ref,
          start,
          end,
          title: [lead.name || lead.email, row.sender_name].filter(Boolean).join(" / "),
          attendee: { email: row.to_email, name: lead.name },
          online: !row.typed_link,
        });
      }
    } catch (err) {
      if (err instanceof CalendarError && err.deleted) return this.newEvent(id);
      const outcome = err instanceof CalendarError ? err.outcome : "unknown";
      if (!(err instanceof UserError)) console.error("[outreach] calendar change failed", err instanceof Error ? err.name : "");
      this.state(id, outcome === "not_done" ? "failed" : "unknown", outcome === "not_done" ? (err as Error).message : UNSURE);
      if (outcome === "unknown") {
        const found = await this.lookUp(this.row(id)).catch(() => null);
        if (found && this.open(id)) this.booked(id, found);
      }
      return;
    }
    this.booked(id, event);
  }

  private state(id: string, state: ChangeRow["cal_state"], error: string | null) {
    this.ctx.db.prepare("UPDATE meeting_changes SET cal_state = ?, error = ?, updated_at = ? WHERE id = ?").run(state, error, this.iso(), id);
  }

  /** Reading the calendar failed before anything was written. */
  private notDone(id: string, err: unknown) {
    const row = this.open(id);
    if (!row) return;
    const why = err instanceof UserError ? err.message : "The calendar couldn't be reached.";
    if (!(err instanceof UserError)) console.error("[outreach] reading the calendar failed", err instanceof Error ? err.name : "");
    // An unclear one stays unclear until it can be looked up.
    this.state(id, row.cal_state === "unknown" ? "unknown" : "failed", why);
  }

  /** Nothing was done and the approval no longer fits: a proposal again. */
  private sendBack(id: string, why: string, clash = false) {
    tx(this.ctx.db, () => {
      const row = this.open(id);
      if (!row) return;
      this.drop(row.lead_id, id);
      this.ctx.db
        .prepare(
          `UPDATE meeting_changes SET status = 'proposed', cal_state = 'none', revision = revision + 1, clash = max(clash, ?), error = ?,
             decided_at = NULL, updated_at = ? WHERE id = ?`,
        )
        .run(clash ? 1 : 0, why, this.iso(), id);
    });
    this.ctx.changed();
  }

  /** The calendar says for sure that our event was deleted: a new one, after the owner's approval. */
  private newEvent(id: string) {
    this.ctx.db.prepare("UPDATE meeting_changes SET event_ref = ?, event_id = NULL, attempted = 0 WHERE id = ?").run(randomUUID(), id);
    this.sendBack(id, EVENT_GONE);
  }

  /** The event an earlier try made is at another time: that time is proposed, and approving it makes no second event. */
  private keepEvent(id: string, event: CalendarEvent) {
    const row = this.row(id);
    const retimed = (s: string) => s.replaceAll(formatTime(row.start_at), formatTime(event.start));
    this.ctx.db
      .prepare("UPDATE meeting_changes SET start_at = ?, end_at = ?, event_id = ?, body = ?, notice_body = ? WHERE id = ?")
      .run(event.start.toISOString(), event.end.toISOString(), event.id, retimed(row.body), retimed(row.notice_body), id);
    this.sendBack(id, `Your calendar has this event on ${formatTime(event.start)}. Check it and approve, or drop it (the event stays).`);
  }

  /** The calendar is the truth: the meeting takes its time. */
  private moved(meeting: MeetingRow, event: CalendarEvent) {
    const at = this.iso();
    tx(this.ctx.db, () => {
      this.ctx.db
        .prepare("UPDATE meetings SET start_at = ?, end_at = ?, updated_at = ? WHERE id = ?")
        .run(event.start.toISOString(), event.end.toISOString(), at, meeting.id);
      this.ctx.db.prepare("UPDATE leads SET meeting_at = ?, updated_at = ? WHERE id = ?").run(event.start.toISOString(), at, meeting.lead_id);
    });
    this.ctx.changed();
  }

  private gone(meeting: MeetingRow) {
    const at = this.iso();
    tx(this.ctx.db, () => {
      this.ctx.db.prepare("UPDATE meetings SET status = 'gone', updated_at = ? WHERE id = ?").run(at, meeting.id);
      this.ctx.db
        .prepare(
          `UPDATE leads SET meeting_at = NULL, meeting_link = NULL,
             status = CASE WHEN status = 'meeting_booked' THEN 'replied' ELSE status END, updated_at = ? WHERE id = ?`,
        )
        .run(at, meeting.lead_id);
    });
  }

  private changedInCalendar(id: string, event: CalendarEvent) {
    const row = this.row(id);
    this.moved(this.meetingRow(row.meeting_id)!, event);
    const retimed = (s: string) => s.replaceAll(formatTime(row.old_start!), formatTime(event.start));
    // The meeting keeps the length it has in the calendar.
    const end = new Date(Date.parse(row.start_at) + event.end.getTime() - event.start.getTime());
    this.ctx.db
      .prepare("UPDATE meeting_changes SET old_start = ?, old_end = ?, end_at = ?, body = ?, notice_body = ? WHERE id = ?")
      .run(event.start.toISOString(), event.end.toISOString(), end.toISOString(), retimed(row.body), retimed(row.notice_body), id);
    this.sendBack(id, `The time was changed in your calendar to ${formatTime(event.start)}. Check it and approve again.`);
  }

  /** The event of a move was deleted: the same proposal becomes a new booking. */
  private bookAgain(id: string) {
    const row = this.row(id);
    this.gone(this.meetingRow(row.meeting_id)!);
    const lead = this.leads.require(row.lead_id);
    const texts = meetingTexts({
      name: lead.name,
      email: lead.email,
      sender: row.sender_name,
      minutes: minute(row.end_at) - minute(row.start_at),
      start: row.start_at,
      invite: true,
    });
    this.ctx.db
      .prepare(
        `UPDATE meeting_changes SET kind = 'book', meeting_id = NULL, old_start = NULL, old_end = NULL, event_ref = ?, attempted = 0, link_expected = ?,
           subject = CASE WHEN ? THEN subject ELSE ? END, body = ?, notice_subject = ?, notice_body = ? WHERE id = ?`,
      )
      .run(
        randomUUID(), this.expectsLink(row.typed_link, undefined, row.calendar_id) ? 1 : 0, lead.last_outbound_at && lead.subject ? 1 : 0,
        texts.subject, texts.body, texts.noticeSubject, texts.noticeBody, id,
      );
    this.sendBack(id, DELETED);
  }

  private booked(id: string, event: CalendarEvent) {
    const row = this.open(id);
    if (!row) return;
    if (minute(event.start) !== minute(row.start_at)) return this.keepEvent(id, event);
    // Remembered only when the calendar has no online meetings at all, not when a link is merely late.
    const key = `outreach_no_online:${row.calendar_id}`;
    if (event.link) this.ctx.db.prepare("DELETE FROM meta WHERE key = ?").run(key);
    else if (event.noOnline) this.ctx.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, '1')").run(key);
    this.ctx.db
      .prepare("UPDATE meeting_changes SET cal_state = 'done', event_id = ?, event_link = ?, error = NULL, updated_at = ? WHERE id = ?")
      .run(event.id, event.link, this.iso(), id);
    this.queue(id);
  }

  /** The meeting is recorded and both approved emails go into the send queue, in one step. */
  private queue(id: string) {
    let queued = false;
    tx(this.ctx.db, () => {
      const row = this.open(id);
      if (!row || (row.cal_state !== "none" && row.cal_state !== "done")) return;
      const at = this.iso();
      if (this.ctx.db.prepare("SELECT 1 FROM email_drafts WHERE lead_id = ? AND to_owner = 0 AND status IN ('sending', 'unknown')").get(row.lead_id)) {
        this.ctx.db.prepare("UPDATE meeting_changes SET error = ? WHERE id = ?").run("Waiting until another email to them is settled.", id);
        return;
      }
      const lead = this.leads.require(row.lead_id);
      // Open follow-ups and answers are overtaken by the meeting.
      this.ctx.db
        .prepare("UPDATE email_drafts SET status = 'cancelled', updated_at = ? WHERE lead_id = ? AND to_owner = 0 AND status IN ('pending', 'approved', 'failed')")
        .run(at, row.lead_id);
      this.ctx.db
        .prepare("UPDATE lead_messages SET step = NULL WHERE lead_id = ? AND step = 'answer' AND rowid <= ?")
        .run(row.lead_id, row.seen_message);
      this.ctx.db.prepare("UPDATE leads SET write_asked = 0, write_error = NULL, write_tries = 0, write_after = NULL WHERE id = ?").run(row.lead_id);

      const old = this.meetingRow(row.meeting_id);
      const link = row.typed_link || row.event_link || old?.link || "";
      const meetingId = old?.id ?? randomUUID();
      if (old) {
        // Moved by hand, the old event no longer says when the meeting is.
        this.ctx.db
          .prepare("UPDATE meetings SET start_at = ?, end_at = ?, link = ?, event_id = CASE WHEN ? THEN event_id END, updated_at = ? WHERE id = ?")
          .run(row.start_at, row.end_at, link, row.calendar_id ? 1 : 0, at, old.id);
      } else {
        this.ctx.db
          .prepare(
            "INSERT INTO meetings (id, lead_id, status, start_at, end_at, link, account_id, event_id, created_at, updated_at) VALUES (?, ?, 'booked', ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(meetingId, row.lead_id, row.start_at, row.end_at, link, row.calendar_id, row.event_id, at, at);
      }
      this.ctx.db
        .prepare(
          `UPDATE leads SET meeting_at = ?, meeting_link = ?, updated_at = ?,
             status = CASE WHEN status IN ('stopped', 'not_interested') THEN status ELSE 'meeting_booked' END WHERE id = ?`,
        )
        .run(row.start_at, link || null, at, row.lead_id);

      // Anything that differs from what was approved makes the email wait for a new approval.
      const account = this.accounts.row(row.account_id);
      const common = !outreachActive(this.ctx.db)
        ? "Outreach was turned off: check it before sending."
        : !account
          ? "The mailbox was removed: check it before sending."
          : account.sender_name !== row.sender_name
            ? "Your sender name changed: check it before sending."
            : Date.parse(row.start_at) <= this.ctx.now().getTime()
              ? "The meeting time has passed: check it before sending."
              : // The notice would miss the link as well.
                row.link_expected && !link
                ? "No meeting link could be made: check it before sending."
                : null;
      const wrote = this.ctx.db
        .prepare(
          "SELECT 1 FROM lead_messages WHERE lead_id = ? AND direction = 'in' AND rowid > ? AND coalesce(intent, '') NOT IN ('auto_reply', 'bounce')",
        )
        .get(row.lead_id, row.seen_message);
      const forLead =
        common ??
        (lead.email !== row.to_email
          ? "The address changed: check it before sending."
          : wrote
            ? "They wrote again: check it before sending."
            : null);
      const refused = leadProblem(this.ctx.db, lead, "meeting");
      const leadDraft = this.insertDraft(row, "lead", {
        to: row.to_email,
        toName: row.to_name,
        subject: withLink(row.subject, link),
        body: withLink(row.body, link),
        accountId: account?.id ?? null,
        status: refused ? "cancelled" : forLead ? "pending" : "approved",
        error: refused ?? forLead,
      });
      const notice = this.insertDraft(row, "owner", {
        to: account?.email ?? row.account_email,
        toName: "",
        subject: withLink(row.notice_subject, link),
        body: withLink(row.notice_body, link),
        accountId: account?.id ?? null,
        status: common ? "pending" : "approved",
        error: common,
      });
      this.ctx.db
        .prepare("UPDATE meeting_changes SET meeting_id = ?, lead_draft_id = ?, notice_draft_id = ?, error = NULL, updated_at = ? WHERE id = ?")
        .run(meetingId, leadDraft, notice, at, id);
      queued = true;
    });
    if (!queued) return;
    this.ctx.changed();
    this.onQueued();
  }

  private insertDraft(
    row: ChangeRow,
    part: "lead" | "owner",
    d: {
      to: string;
      toName: string;
      subject: string;
      body: string;
      accountId: string | null;
      status: "approved" | "pending" | "cancelled";
      error: string | null;
      unsure?: string | null;
    },
  ): string {
    const id = randomUUID();
    const at = this.iso();
    const approved = d.status === "approved";
    this.ctx.db
      .prepare(
        `INSERT INTO email_drafts (id, lead_id, kind, to_email, to_name, subject, body, attachments, attachment_stamp, account_id, approved_revision,
           status, send_at, unsure_message_id, incoming_message_id, error, approved_at, meeting_change_id, to_owner, created_at, updated_at)
         VALUES (?, ?, 'meeting', ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id, row.lead_id, d.to, d.toName, d.subject, d.body, attachmentStamp(this.ctx.filesFolder, []), d.accountId, approved ? 1 : null,
        d.status, at, d.unsure ?? null, part === "lead" ? row.incoming_message_id : null, d.error, approved ? at : null, row.id,
        part === "owner" ? 1 : 0, at, at,
      );
    return id;
  }

  // ── A reply that asks for a meeting ───────────────────────────────────

  /** Reads what it needs and changes no proposal or email; the writer stores the result if the lead is still as it was. */
  async forReply(leadId: string, preferred: string | null, messageId: string, accountId: string): Promise<ReplyPlan | null> {
    const s = this.stored();
    const lead = this.leads.require(leadId);
    if (s.mode === "ask") return null;
    // A meeting GrowMos booked is moved here; the link is for those who have none.
    if (s.mode === "link" && !this.coming(leadId)) {
      if (!s.bookingLink) return null;
      return { kind: "link", body: bookingLinkText(lead.name, s.bookingLink, this.accounts.row(accountId)?.sender_name ?? "") };
    }
    // One proposal per message: "write again" after it was dropped gives an ordinary answer.
    if (this.ctx.db.prepare("SELECT 1 FROM meeting_changes WHERE incoming_message_id = ?").get(messageId)) return null;
    if (meetingUnderWay(this.ctx.db, leadId)) return null;
    const note = (why: string): ReplyPlan => ({ kind: "answer", note: why });
    try {
      let meeting = this.coming(leadId);
      let warning: string | null = null;
      if (meeting?.event_id && meeting.account_id) {
        const event = await this.calendar(meeting.account_id).get(meeting.event_id);
        if (!event) {
          this.gone(meeting);
          warning = "The earlier meeting was deleted in your calendar.";
          meeting = undefined;
        } else if (differs(event, meeting)) {
          this.moved(meeting, event);
          meeting = this.meetingRow(meeting.id)!;
          warning = "The time was changed in your calendar.";
        }
      }
      // Booked, and no other time wanted.
      if (meeting && preferred && minute(preferred) === minute(meeting.start_at)) return null;
      const hours = { ...s, minutes: Math.round(this.lengthOf(meeting) / 60_000) };
      const [from, to] = searchSpan(hours, this.ctx.now());
      const wished = preferred ? new Date(preferred) : null;
      const calendarId = this.calendarFor(meeting);
      let busy: Busy[] = [];
      if (calendarId) {
        // Their time may lie beyond the days that are searched: only the hours around it are read as well.
        const beyond = wished && wished.getTime() + hours.minutes * 60_000 > to.getTime() ? wished : null;
        if (beyond) busy = await this.calendar(calendarId).busy(beyond, new Date(beyond.getTime() + hours.minutes * 60_000));
        busy = [...busy, ...(await this.readBusy(calendarId, from, to))];
      }
      if (meeting) busy = without(busy, { start: new Date(meeting.start_at), end: new Date(meeting.end_at) });
      const all = [...busy, ...this.ownBusy({ meeting: meeting?.id })];
      let free = freeSlots(hours, all, this.ctx.now()).filter((x) => !meeting || minute(x.start) !== minute(meeting.start_at));
      if (wished) free = free.sort((a, b) => Math.abs(a.start.getTime() - wished.getTime()) - Math.abs(b.start.getTime() - wished.getTime()));
      // Their own time, when it is free and in working hours, even between the half hours.
      const theirs =
        wished &&
        wished.getTime() >= this.ctx.now().getTime() + s.noticeHours * 3_600_000 &&
        fits(hours, wished) &&
        !overlaps(wished, new Date(wished.getTime() + hours.minutes * 60_000), all);
      const best = theirs ? wished : free[0]?.start;
      if (!best) return note("No free time was found in your calendar.");
      const options = free
        .filter((x) => x.start.getTime() !== best.getTime())
        .slice(0, 3)
        .map((x) => ({ start: x.start.toISOString(), end: x.end.toISOString() }));
      if (wished && !theirs) warning = [warning, `The time they asked for (${formatTime(wished)}) isn't free.`].filter(Boolean).join(" ");
      // Prepared here, so whatever refuses it ends in an answer with a note.
      const prepared = this.prepare({ leadId, start: best.toISOString(), accountId }, { busy, note: warning, options, incomingMessageId: messageId });
      return { kind: "proposal", commit: () => void this.commit(prepared, "reply") };
    } catch (err) {
      if (!(err instanceof UserError)) console.error("[outreach] preparing a meeting failed", err instanceof Error ? err.name : "");
      return note(err instanceof UserError ? `Your calendar couldn't be checked: ${err.message}` : "Your calendar couldn't be checked.");
    }
  }

  // ── Views ─────────────────────────────────────────────────────────────

  private row(id: string): ChangeRow {
    const row = this.ctx.db.prepare("SELECT * FROM meeting_changes WHERE id = ?").get(id) as ChangeRow | undefined;
    if (!row) throw new UserError("That meeting proposal no longer exists.");
    return row;
  }

  private proposed(id: string, revision: number): ChangeRow {
    const row = this.row(id);
    if (row.status !== "proposed") throw new UserError("This was already handled.");
    if (row.revision !== revision) throw new UserError("This proposal changed since you saw it. Check it again.");
    return row;
  }

  get(id: string): MeetingChange | null {
    const row = this.ctx.db.prepare("SELECT * FROM meeting_changes WHERE id = ?").get(id) as ChangeRow | undefined;
    return row ? this.view(row) : null;
  }

  list(filter: { leadId?: string } = {}): MeetingList {
    const leadId = filter.leadId;
    const meetings = (
      leadId
        ? this.ctx.db.prepare("SELECT * FROM meetings WHERE lead_id = ? ORDER BY start_at DESC").all(leadId)
        : this.ctx.db.prepare("SELECT * FROM meetings WHERE status = 'booked' AND end_at > ? ORDER BY start_at LIMIT 200").all(this.iso())
    ) as MeetingRow[];
    const changes = (
      leadId
        ? this.ctx.db.prepare("SELECT * FROM meeting_changes WHERE lead_id = ? ORDER BY created_at DESC, rowid DESC").all(leadId)
        : this.ctx.db
            .prepare(
              `SELECT c.* FROM meeting_changes c WHERE c.status = 'proposed' OR (c.status = 'approved' AND (c.lead_draft_id IS NULL OR
                 (c.end_at > ? AND EXISTS (SELECT 1 FROM email_drafts d WHERE d.id IN (c.lead_draft_id, c.notice_draft_id)
                    AND d.status NOT IN ('sent', 'skipped')))))
               ORDER BY c.created_at, c.rowid LIMIT 200`,
            )
            .all(this.iso())
    ) as ChangeRow[];
    return {
      meetings: meetings.map((m): Meeting => {
        const lead = this.leads.require(m.lead_id);
        return {
          id: m.id,
          leadId: m.lead_id,
          leadName: lead.name,
          leadEmail: lead.email,
          start: m.start_at,
          end: m.end_at,
          link: m.link,
          inCalendar: m.event_id !== null,
          status: m.status,
          createdAt: m.created_at,
          updatedAt: m.updated_at,
        };
      }),
      changes: changes.map((c) => this.view(c)),
    };
  }

  private view(r: ChangeRow): MeetingChange {
    const lead: LeadRow = this.leads.require(r.lead_id);
    const account: AccountRow | undefined = this.accounts.row(r.account_id);
    const email = (draftId: string | null): MeetingPart => {
      const draft = draftId ? this.drafts.get(draftId) : null;
      if (!draft) return { state: r.status === "rejected" ? "not_sent" : "waiting", error: null, draftId: null, revision: null, accountId: null };
      const states = {
        pending: "needs_approval",
        approved: "waiting",
        sending: "working",
        sent: "done",
        failed: "failed",
        unknown: "unknown",
        cancelled: "not_sent",
        skipped: "not_sent",
      } as const;
      return {
        state: states[draft.status],
        error: draft.status === "approved" ? draft.warning : draft.error,
        draftId: draft.id,
        revision: draft.revision,
        accountId: draft.accountId,
      };
    };
    const calendarStates = { none: "waiting", todo: "waiting", doing: "working", done: "done", failed: "failed", unknown: "unknown" } as const;
    const inDoubt = r.cal_state === "failed" || r.cal_state === "unknown";
    const warnings: string[] = [];
    if (r.status === "proposed") {
      if (Date.parse(r.start_at) <= this.ctx.now().getTime()) warnings.push("This time has passed.");
      if (r.clash) warnings.push("That time is already taken.");
      if (!r.link_expected) warnings.push("No meeting link: the emails go out without one.");
      else if (!r.body.includes(MEETING_LINK_MARKER)) warnings.push("The email to them has no meeting link in it.");
      if (r.note) warnings.push(r.note);
    }
    return {
      id: r.id,
      leadId: r.lead_id,
      leadName: lead.name,
      leadEmail: lead.email,
      meetingId: r.meeting_id,
      kind: r.kind,
      status: r.status,
      revision: r.revision,
      createdBy: r.created_by,
      start: r.start_at,
      end: r.end_at,
      oldStart: r.old_start,
      oldEnd: r.old_end,
      accountId: r.account_id,
      accountEmail: account?.email ?? null,
      calendar: r.calendar_id !== null,
      link: r.typed_link,
      linkExpected: r.link_expected === 1,
      subject: r.subject,
      body: r.body,
      noticeSubject: r.notice_subject,
      noticeBody: r.notice_body,
      subjectFixed: Boolean(lead.last_outbound_at && lead.subject),
      clash: r.clash === 1,
      eventKept: r.status === "proposed" && r.event_id !== null,
      warnings,
      options: JSON.parse(r.options) as MeetingSlot[],
      error: r.error,
      parts: {
        calendar: r.calendar_id
          ? {
              state: r.status === "rejected" && r.cal_state !== "done" ? "not_sent" : calendarStates[r.cal_state],
              error: inDoubt ? r.error : null,
              draftId: null,
              revision: null,
              accountId: null,
            }
          : { state: "none", error: null, draftId: null, revision: null, accountId: null },
        lead: email(r.lead_draft_id),
        owner: email(r.notice_draft_id),
      },
      decidedAt: r.decided_at,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private iso() {
    return this.ctx.now().toISOString();
  }
}

/** Another start or another length, in whole minutes. */
const differs = (event: CalendarEvent, at: { start_at: string; end_at: string }) =>
  minute(event.start) !== minute(at.start_at) || minute(event.end) !== minute(at.end_at);

/** Inside working days and hours (for a time they named themselves). */
function fits(hours: { minutes: number; startHour: number; endHour: number; workDays: number[] }, start: Date): boolean {
  const at = start.getHours() * 60 + start.getMinutes();
  return hours.workDays.includes(start.getDay()) && at >= hours.startHour * 60 && at + hours.minutes <= hours.endHour * 60;
}
