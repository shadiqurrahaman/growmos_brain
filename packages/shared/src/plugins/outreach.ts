/**
 * The Outreach plugin's part of the contract. The base (../index.ts) uses nothing of it except `OutreachApi`.
 */

import type { ChatLine } from "../index";
import type { EmailTemplate, EmailTemplateInput, TemplateHelpInput, TemplateUse } from "./emailTemplates";

// ── Outreach: leads, emails, mail accounts ─────────────────────────────────

export type LeadStatus =
  | "scheduled"
  | "sending"
  | "sent"
  | "replied"
  | "meeting_booked"
  | "not_interested"
  | "failed"
  | "stopped";

/**
 * pending = waits for the owner; approved = in the send queue; sending; sent; skipped; cancelled; failed = nothing left,
 * can be retried; unknown = it may have left: never repeated until it is found or the owner decides.
 */
export type DraftStatus = "pending" | "approved" | "sending" | "sent" | "skipped" | "cancelled" | "failed" | "unknown";

export type DraftKind = "first" | "reply" | "followup" | "meeting";

export type Lead = {
  id: string;
  email: string;
  name: string;
  company: string;
  description: string;
  status: LeadStatus;
  accountId: string | null;
  accountEmail: string | null;
  /** File names inside the GrowMos files folder. */
  attachments: string[];
  /** Earliest time the first email may go out. */
  sendAt: string;
  subject: string | null;
  followupsSent: number;
  lastOutboundAt: string | null;
  /** Latest email in either direction. */
  lastActivityAt: string | null;
  error: string | null;
  meetingAt: string | null;
  meetingLink: string | null;
  sourceUrl: string | null;
  /** null = the address came from the owner. false = unverified, cannot be emailed. */
  emailVerified: boolean | null;
  /** "you", "import", "agent" or "finder". */
  createdBy: string;
  /** The address is on the do-not-contact list. */
  blocked: boolean;
  /** The email that still needs something (waiting, queued, failed, unknown), or null. */
  openDraft: { id: string; kind: DraftKind; status: DraftStatus } | null;
  /** What their latest reply is about, or null (no reply yet, or not read by the AI yet). */
  intent: ReplyIntent | null;
  summary: string | null;
  /** The meeting time they named, UTC, or null. */
  preferredTime: string | null;
  /** "Read it in your mailbox." when the text of their latest reply couldn't be read. */
  notice: string | null;
  /** The AI writer: writing for this lead right now, asked to and not begun (or trying again later), gave up (offer "Write again"), or neither. */
  writing: "writing" | "waiting" | "failed" | null;
  writeError: string | null;
  createdAt: string;
  updatedAt: string;
};

export type LeadMessage = {
  id: string;
  direction: "in" | "out";
  kind: string;
  subject: string;
  body: string;
  intent: ReplyIntent | null;
  summary: string | null;
  preferredTime: string | null;
  /** Who wrote a received email ("" when it couldn't be read any more); null for our own. */
  fromEmail: string | null;
  createdAt: string;
};

/** What a lead's reply wants. `bounce` = the address doesn't accept mail. */
export type ReplyIntent = "meeting" | "question" | "not_interested" | "auto_reply" | "bounce" | "other";

export type EmailDraft = {
  id: string;
  leadId: string;
  leadName: string;
  leadCompany: string;
  kind: DraftKind;
  to: string;
  /** The recipient name on this email. */
  toName: string;
  subject: string;
  body: string;
  attachments: string[];
  /**
   * The mailbox that would send it (fixed once approved); after that, the one it went from. Null when there is
   * none that works: a chosen one is never swapped for the default.
   */
  accountId: string | null;
  accountEmail: string | null;
  /** The mailbox chosen for this email (its own, else the lead's), also when it is broken or was removed. */
  chosenAccountId: string | null;
  /** Pass this back to approve, edit, reschedule, skip or retry exactly what was seen. */
  revision: number;
  status: DraftStatus;
  /** UTC. Not sent before this time. */
  sendAt: string;
  /** The message this answers, or null. */
  incoming: { subject: string; body: string; createdAt: string } | null;
  error: string | null;
  /** Titles of the knowledge the AI wrote it with (empty for the owner's own text, and when none matched). */
  sources: string[];
  /** A sentence to show on the draft, or null. */
  warning: string | null;
  attemptedAt: string | null;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Set on the emails of a booking or move (`kind` is "meeting"): the id of that meeting change. */
  meetingId: string | null;
  /** True for the notice to the owner (it goes to the sending mailbox itself, not to the lead). */
  toOwner: boolean;
};

export type LeadDetail = Lead & { messages: LeadMessage[]; drafts: EmailDraft[] };

export type LeadFilter = {
  status?: LeadStatus;
  query?: string;
  accountId?: string;
  /** Only leads that failed or have an email needing the owner. */
  attention?: boolean;
  sort?: "activity" | "name" | "send" | "status";
  page?: number;
  perPage?: number;
};

export type LeadList = { leads: Lead[]; total: number };

export type NewLead = {
  email: string;
  name?: string;
  company?: string;
  description: string;
  /** "YYYY-MM-DD HH:MM" local time or ISO; empty = as soon as approved. */
  sendAt?: string;
  accountId?: string;
  attachments?: string[];
  /** Add although this address is already a lead. */
  again?: boolean;
};

/** One line of the chat beside a new email. */
export type ComposeMessage = ChatLine;

/** What is on screen when the owner asks the AI for help; the last message is the owner's. */
export type ComposeHelpInput = {
  to?: string;
  name?: string;
  company?: string;
  subject?: string;
  body?: string;
  accountId?: string | null;
  /** The template to write it from. The AI fills it in and asks in `reply` for what it doesn't know. */
  template?: TemplateUse;
  messages: ComposeMessage[];
};

/** `email` is the whole new text; null when the AI only asks or answers something. */
export type ComposeHelp = { reply: string; email: { subject: string; body: string } | null };

export type ComposeInput = {
  to: string;
  name?: string;
  company?: string;
  subject: string;
  body: string;
  attachments?: string[];
  /** "YYYY-MM-DDTHH:MM" local time or ISO; empty = now. A past time is refused. */
  sendAt?: string;
  /** The mailbox shown as "From". */
  accountId: string | null;
  /** What the owner told the AI about them: kept with the lead for replies and follow-ups. */
  notes?: string;
  /** Write although this address is already a lead. */
  again?: boolean;
  /** true: the owner's click on Send approves exactly this email. false: it waits under Approvals. */
  send: boolean;
};

export type DraftRef = { id: string; revision: number };
/** An approval also says which mailbox the owner saw (the draft's `accountId`); another one now is refused. */
export type DraftApproval = DraftRef & { accountId: string | null };
export type DraftResult = { id: string; ok: boolean; error: string | null };

export type DraftEdit = {
  id: string;
  revision: number;
  subject?: string;
  body?: string;
  toName?: string;
  attachments?: string[];
  accountId?: string;
};

/**
 * Save and approve together. `seenAccountId` is the draft's `accountId` as shown; a mailbox chosen in the same
 * edit (`accountId`) counts instead.
 */
export type DraftSaveApprove = DraftEdit & { seenAccountId: string | null };

export type DoNotContactReason = "not_interested" | "asked_to_stop" | "stopped" | "owner";
export type DoNotContact = { email: string; reasons: DoNotContactReason[]; createdAt: string };

export type OutreachNumbers = {
  /** False while the Outreach plugin is off: nothing is sent. */
  active: boolean;
  leads: number;
  byStatus: Partial<Record<LeadStatus, number>>;
  /** Emails waiting for the owner's approval. */
  waitingDrafts: number;
  /** Approved, not sent yet. */
  queued: number;
  failed: number;
  unknown: number;
  waitingCards: number;
  sentToday: number;
  sentLast7Days: number;
  repliesLast7Days: number;
  /** Why no email is being written (AI key or credit), or null. It goes on by itself once that is fixed. */
  paused: string | null;
  /** Meeting proposals waiting, and bookings or moves whose calendar part failed or is unknown. */
  meetingsWaiting: number;
  /** Booked meetings that are not over yet. */
  meetingsComing: number;
  /** Lead searches that ended and were not opened yet. */
  newSearches: number;
};

// ── Dashboard ────────────────────────────────────────────────────────────

/** The last 7 or 30 days (today included), or everything. */
export type DashboardRange = "7" | "30" | "all";
/** `change`: against the same number of days before, null when there is nothing to compare. `trend`: 12 points. */
export type DashboardMetric = { value: number; change: number | null; trend: number[] };
/** `start` is the local midnight a bar begins at. */
export type DashboardActivity = { unit: "day" | "week" | "month"; points: { start: string; sent: number; replies: number }[] };
/** `email`: approved ones; `followup`: those the AI will write. `at`, `who` and `leadId` are the first of `count`. */
export type DashboardComing = { kind: "meeting" | "email" | "followup"; at: string; count: number; who: string; leadId: string };
/** `reply` is ours, `received` is theirs. For `meeting`, `text` is its start time. `review`: something of it waits in Approvals. */
export type DashboardEvent = {
  kind: "received" | "bounce" | "first" | "followup" | "reply" | "meeting" | "failed";
  at: string;
  leadId: string;
  who: string;
  text: string;
  intent: ReplyIntent | null;
  review: boolean;
};

export type OutreachDashboard = {
  range: DashboardRange;
  active: boolean;
  paused: string | null;
  leads: number;
  contacted: DashboardMetric;
  sent: DashboardMetric;
  /** Percent of the leads contacted in this time who have answered by now; `replied` is how many. */
  replyRate: DashboardMetric;
  replied: number;
  meetings: DashboardMetric;
  waiting: { total: number; first: number; reply: number; followup: number; meeting: number };
  activity: DashboardActivity;
  /** All leads, whatever the range. */
  pipeline: { leads: number; contacted: number; replied: number; meeting: number; notEmailed: number; stopped: number; failed: number };
  replyTypes: Record<ReplyIntent, number>;
  coming: DashboardComing[];
  accounts: MailAccount[];
  recent: DashboardEvent[];
};

// ── Finding new leads ────────────────────────────────────────────────────

export type LeadSearchInput = {
  who: string;
  /** Region, city or country: the owner decides where to look. */
  where: string;
  /** How many companies, 1 to 25 (10 when left out). */
  count?: number;
  wishes?: string;
};

export type LeadSearchStatus = "running" | "done" | "stopped" | "failed";

export type LeadSearch = {
  id: string;
  who: string;
  where: string;
  wishes: string;
  count: number;
  status: LeadSearchStatus;
  /** What it is doing now ("" when it is over). */
  step: string;
  /** Why it failed or stopped, or a note ("nothing found"), or null. */
  error: string | null;
  /** Companies listed, and how many of them can be added. */
  found: number;
  ready: number;
  aiCalls: number;
  /** 0 where the provider does not report them. Web searches are billed extra. */
  tokensIn: number;
  tokensOut: number;
  /** Web pages read. */
  pages: number;
  /** False after it ended, until it is opened. */
  seen: boolean;
  createdAt: string;
  finishedAt: string | null;
};

/** `no_email` and `domain_bad` can't be chosen; neither can the others but `ready`. */
export type LeadCandidateState = "ready" | "no_email" | "domain_bad" | "already_lead" | "blocked" | "duplicate" | "added" | "dismissed";

export type LeadCandidate = {
  id: string;
  searchId: string;
  company: string;
  /** Links are http or https, or null. */
  website: string | null;
  /** Where the web search found the company. */
  sourceUrl: string | null;
  /** The person, only when named on the proof page ("" otherwise). */
  contact: string;
  role: string;
  email: string;
  /** A company mailbox like info@, not a person's. */
  generalAddress: boolean;
  /** The page the address is published on. */
  proofUrl: string | null;
  /** Why they fit, in the AI's words. */
  reason: string;
  /** False: whether the address's domain takes mail couldn't be checked; adding checks again. */
  mailChecked: boolean;
  state: LeadCandidateState;
  note: string;
  leadId: string | null;
};

export type LeadSearchDetail = LeadSearch & { candidates: LeadCandidate[] };

export type LeadSearchOptions = {
  available: boolean;
  /** Why no search can start now, or null. */
  reason: string | null;
  /** The id of the running search, or null. */
  running: string | null;
  usedToday: number;
  dailyLimit: number;
  maxCount: number;
  defaultCount: number;
  /** The most AI calls and web pages one search uses. */
  maxAiCalls: number;
  maxPages: number;
  /** The most the AI can write in one search, in tokens. */
  maxOutputTokens: number;
  costNote: string;
};

export type LeadAddResult = { added: number; skipped: { id: string; company: string; reason: string }[] };

export type OutreachSettings = {
  /** Write follow-ups when there is no reply. */
  followups: boolean;
  /** Days after the first email, then after the first follow-up (1 to 60). */
  firstWaitDays: number;
  secondWaitDays: number;
};

export type MailProviderId = "gmail" | "outlook" | "yahoo" | "zoho" | "imap";

/** What the connect screen shows for one kind of mailbox. Servers are "" when the owner has to fill them in. */
export type MailProviderInfo = {
  id: MailProviderId;
  label: string;
  /** What it needs, one short sentence. */
  summary: string;
  help: string;
  helpUrl: string | null;
  /** False = only by signing in (Outlook). */
  password: boolean;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: "ssl" | "starttls";
};

export type MailAccount = {
  id: string;
  provider: MailProviderId;
  email: string;
  isDefault: boolean;
  dailyLimit: number;
  sentToday: number;
  status: "pending" | "ok" | "error";
  error: string | null;
  /** How it signs in: a password, or "Sign in with" Google or Microsoft. */
  auth: "password" | "google" | "microsoft";
  senderName: string;
  /** Last time its inbox was read successfully, or null. */
  checkedAt: string | null;
  /** Signed in with Google or Microsoft with calendar permission: meetings can be booked in its calendar. */
  calendar: boolean;
  /** What a password mailbox was connected with, to fill in the form when it is connected again. Null for "Sign in with". */
  server: { username: string | null; imapHost: string | null; imapPort: number | null; smtpHost: string | null; smtpPort: number | null; smtpSecurity: "ssl" | "starttls" | null } | null;
};

/** The password is only used to connect; it is never returned or stored in the database. */
export type MailConnectInput = {
  provider: MailProviderId;
  email: string;
  username?: string;
  password?: string;
  imapHost?: string;
  imapPort?: number;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecurity?: "ssl" | "starttls" | "none";
  /** The name emails are signed and sent with. */
  senderName?: string;
};

/** "Sign in with" availability: false when this build has no client id, so only the app password is offered. */
export type MailSignInOptions = { google: boolean; microsoft: boolean };
/** `calendar`: also ask for calendar permission (for booking meetings). A permission given before is kept. */
export type MailSignInInput = {
  provider: "gmail" | "outlook";
  senderName?: string;
  calendar?: boolean;
  /** Reconnect: the mailbox being signed in again. Its calendar permission is asked for, and no other address is taken. */
  accountId?: string;
};
/** Microsoft only: the code the owner types on the page. */
export type MailSignInCode = { userCode: string; verificationUri: string };

export type LeadImportRow = {
  /** Row number in the file (the header is row 1). */
  row: number;
  email: string;
  name: string;
  company: string;
  description: string;
  /** ISO, or null = as soon as approved. */
  sendAt: string | null;
  from: string;
  /** The first email as written in the file ("" = none); it is used unchanged. */
  subject: string;
  body: string;
  /** Why this row can't be imported, or null. */
  problem: string | null;
  /** Why it looks like a repeat (it can still be ticked), or null. */
  duplicate: string | null;
};

export type LeadImportPreview = { token: string; fileName: string; rows: LeadImportRow[]; warnings: string[] };
/** `emails`: how many came with their own first email, now waiting for approval. */
export type LeadImportResult = { added: number; emails: number; skipped: { row: number; reason: string }[] };

// ── Meetings ───────────────────────────────────────────────────────────────

/**
 * The one marker in a meeting text where the engine puts the meeting link. Show it as "Meeting link". Without a link,
 * the line that holds it is left out.
 */
export const MEETING_LINK_MARKER = "[Meeting link]";

/** "ask": the owner answers meeting requests; "link": the booking link is offered; "calendar": free times from a calendar. */
export type MeetingMode = "ask" | "link" | "calendar";

export type MeetingSettings = {
  mode: MeetingMode;
  /** https only; "" when none. */
  bookingLink: string;
  /** The mailbox whose calendar is used. */
  calendarAccountId: string | null;
  minutes: number;
  /** Working hours, whole hours in the PC's local time. */
  startHour: number;
  endHour: number;
  /** 0 = Sunday ... 6 = Saturday. */
  workDays: number[];
  noticeHours: number;
  daysAhead: number;
  /** Why the chosen calendar can't be used right now, or null. */
  calendarProblem: string | null;
};

export type MeetingSettingsInput = Partial<Omit<MeetingSettings, "calendarProblem">>;

export type MeetingSlot = { start: string; end: string };

/** A booked meeting. "gone": it was deleted in the calendar. */
export type Meeting = {
  id: string;
  leadId: string;
  leadName: string;
  leadEmail: string;
  start: string;
  end: string;
  link: string;
  inCalendar: boolean;
  status: "booked" | "gone";
  createdAt: string;
  updatedAt: string;
};

export type MeetingPartName = "calendar" | "lead" | "owner";

/**
 * "none": there is no such part (no calendar). "needs_approval": the email waits in the email list (something changed
 * after the approval). "not_sent": it was cancelled or skipped; `retry` sends it after all.
 */
export type MeetingPartState = "none" | "waiting" | "working" | "done" | "failed" | "unknown" | "needs_approval" | "not_sent";

export type MeetingPart = {
  state: MeetingPartState;
  /** Why it waits or failed, or null. */
  error: string | null;
  /** The email of this part (lead and owner parts, once the calendar part is done). */
  draftId: string | null;
  /** That email's revision and mailbox, to pass to `retry`. */
  revision: number | null;
  accountId: string | null;
};

/** One booking or move: first a proposal, then, once approved, what happened to its three parts. */
export type MeetingChange = {
  id: string;
  leadId: string;
  leadName: string;
  leadEmail: string;
  meetingId: string | null;
  kind: "book" | "move";
  status: "proposed" | "approved" | "rejected";
  /** Pass it to `approve` and `update`: it moves whenever something the owner approves changed. */
  revision: number;
  createdBy: "you" | "agent" | "reply";
  start: string;
  end: string;
  oldStart: string | null;
  oldEnd: string | null;
  /** The mailbox that sends both emails; the notice goes to its own address. */
  accountId: string;
  accountEmail: string | null;
  /** True when a calendar event is made or moved. */
  calendar: boolean;
  /** A link the owner typed ("" when none). */
  link: string;
  /** False: the emails go out without a link line (show that before approving). */
  linkExpected: boolean;
  /** The texts with MEETING_LINK_MARKER in place of the link. */
  subject: string;
  body: string;
  noticeSubject: string;
  noticeBody: string;
  /** The subject is that of the running conversation and can't be changed. */
  subjectFixed: boolean;
  /** The time is taken in the calendar (allowed, but show it). */
  clash: boolean;
  /** An earlier try already made the event at this time: the time can't be changed, only approved or dropped. */
  eventKept: boolean;
  warnings: string[];
  /** Other free times, when the agent proposed this one. */
  options: MeetingSlot[];
  /** Why it needs attention (refused at approval, calendar failed), or null. */
  error: string | null;
  parts: Record<MeetingPartName, MeetingPart>;
  /** When the owner approved it, or null. */
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type MeetingProposalInput = {
  leadId: string;
  /** Local "YYYY-MM-DDTHH:MM" or ISO. Not given: the first free time. */
  start?: string;
  /** An https link of the owner's own; it is used instead of the calendar's. */
  link?: string;
  /** The sending mailbox; not given: the lead's, else the default one. */
  accountId?: string;
};

export type MeetingEdit = {
  id: string;
  revision: number;
  start?: string;
  link?: string;
  accountId?: string;
  subject?: string;
  body?: string;
  noticeSubject?: string;
  noticeBody?: string;
};

export type MeetingList = {
  /** Without `leadId`: coming ones. With it: all of that lead. */
  meetings: Meeting[];
  /** Without `leadId`: proposals and approved ones with a part that is not done. With it: the lead's history, newest first. */
  changes: MeetingChange[];
};

export type OutreachApi = {
  leads: {
    list(filter?: LeadFilter): Promise<LeadList>;
    get(id: string): Promise<LeadDetail | null>;
    add(input: NewLead): Promise<Lead>;
    /** A new `sendAt` also moves the first email that is not sent yet. */
    update(input: { id: string; name?: string; company?: string; description?: string; sendAt?: string }): Promise<Lead>;
    /** No more emails to these addresses (they go on the do-not-contact list). Returns how many were stopped. */
    stop(ids: string[]): Promise<number>;
    /** Lifts an owner's stop. Returns how many were resumed. */
    resume(ids: string[]): Promise<number>;
    /** Opens the file picker (.xlsx or .csv) and reads the file. Nothing is saved. null = cancelled. */
    importPreview(): Promise<LeadImportPreview | null>;
    /** Imports the ticked rows of that preview (once). `subject`: for emails in the file that have none (then required). */
    importCommit(token: string, rows: number[], subject?: string): Promise<LeadImportResult>;
  };
  /** Finding new leads on the web. Nothing is emailed; `outreach.onChanged` fires while a search runs. */
  finder: {
    options(): Promise<LeadSearchOptions>;
    /** Starts a search in the background (one at a time) and returns it at once. */
    start(input: LeadSearchInput): Promise<LeadSearch>;
    /** Stops it; what was found so far stays. */
    stop(id: string): Promise<LeadSearch>;
    /** Newest first. */
    list(): Promise<LeadSearch[]>;
    /** With its results. Opening a finished search marks it as seen. */
    get(id: string): Promise<LeadSearchDetail | null>;
    /** The chosen `ready` results become leads, checked again. Every email still needs its own approval. */
    add(searchId: string, candidateIds: string[], options?: { sendAt?: string; accountId?: string }): Promise<LeadAddResult>;
    /** These are not wanted: later searches leave these companies out. */
    dismiss(searchId: string, candidateIds: string[]): Promise<LeadSearchDetail>;
    /** Takes a dismissal back: each result is what it was before, and later searches may list the company again. */
    restore(searchId: string, candidateIds: string[]): Promise<LeadSearchDetail>;
  };
  outreach: {
    numbers(): Promise<OutreachNumbers>;
    dashboard(range: DashboardRange): Promise<OutreachDashboard>;
    /** Without `status`: everything that needs something (pending, approved, sending, failed, unknown). */
    drafts(filter?: { status?: DraftStatus | DraftStatus[]; leadId?: string }): Promise<EmailDraft[]>;
    /** An email the owner writes for a lead. It still has to be approved. */
    createDraft(input: { leadId: string; subject?: string; body: string }): Promise<EmailDraft>;
    /** Any change makes a new revision that needs a new approval. Refused once it is sending, sent or unknown. */
    updateDraft(input: DraftEdit): Promise<EmailDraft>;
    /** Saves the edit and approves the result, both or neither. */
    saveAndApprove(input: DraftSaveApprove): Promise<EmailDraft>;
    /**
     * Changes only the send time of waiting or approved emails; an approval stays. `sendAt`: local
     * "YYYY-MM-DDTHH:MM" or ISO; "" = as soon as possible. A past time is refused. One result per email.
     */
    reschedule(items: DraftRef[], sendAt: string): Promise<DraftResult[]>;
    /** One result per email; a changed one is refused without stopping the others. */
    approve(items: DraftApproval[]): Promise<DraftResult[]>;
    skip(id: string, revision: number): Promise<EmailDraft>;
    /** For a failed email: the click approves it again. */
    retry(id: string, revision: number, accountId: string | null): Promise<EmailDraft>;
    /** For an unknown one: looks in the mailbox. Stays unknown when it is not there. */
    checkUnknown(id: string): Promise<EmailDraft>;
    /** For an unknown one: the owner says it was sent, or wants it sent again. */
    settleUnknown(id: string, choice: "sent" | "send_again", revision: number): Promise<EmailDraft>;
    /**
     * The AI changes a waiting or failed email as the owner asks: a new revision that needs approval. Takes as long
     * as the AI does. Refused (the owner's version is kept) if the email changed meanwhile.
     */
    rewrite(id: string, revision: number, instruction: string): Promise<EmailDraft>;
    /** The AI helps with a new email that isn't saved yet. Stores and sends nothing. Takes as long as the AI does. */
    composeHelp(input: ComposeHelpInput): Promise<ComposeHelp>;
    /** A new email written by the owner: makes the lead and its first email together, or neither. */
    compose(input: ComposeInput): Promise<EmailDraft>;
    /**
     * Has the AI write the first email to these leads. Only this (or writeAgain) starts a first email, never a connected
     * mailbox or a new lead. With a template its text is kept word for word and the AI adds only the personal line.
     * Leaves out those that already have one or can't be emailed. Returns at once: for how many.
     */
    writeFirst(leadIds: string[], template?: TemplateUse): Promise<number>;
    /** Oldest first; the ready-made ones are added the first time. */
    templates(): Promise<EmailTemplate[]>;
    /** New without `id`. Refused when a field is unknown or the name is taken; gaps may stay open. */
    saveTemplate(input: EmailTemplateInput): Promise<EmailTemplate>;
    /** Emails already asked for or written with it stay as they are. */
    deleteTemplate(id: string): Promise<void>;
    /** The AI drafts a template from a description, or changes the one on screen. Stores nothing. */
    templateHelp(input: TemplateHelpInput): Promise<TemplateUse>;
    /** The same for one lead, also one it gave up on or whose email was skipped. Returns at once. */
    writeAgain(leadId: string): Promise<Lead>;
    /**
     * Opens the file picker. Returns names for `attachments`; a file from outside the GrowMos folder is copied into it.
     * [] = cancelled.
     */
    pickAttachments(): Promise<string[]>;
    settings(): Promise<OutreachSettings>;
    setSettings(settings: Partial<OutreachSettings>): Promise<OutreachSettings>;
    /** Reads the inboxes now (they are read every 2 minutes anyway). Resolves when done. */
    checkNow(): Promise<void>;
    doNotContact(): Promise<DoNotContact[]>;
    block(email: string): Promise<void>;
    /** Only the owner can lift it. */
    unblock(email: string): Promise<void>;
    /** Pushed when leads, emails, mailboxes, meetings or searches change. */
    onChanged(listener: () => void): () => void;
  };
  mail: {
    /** The kinds of mailbox that can be connected, with their help texts and default servers. */
    providers(): Promise<MailProviderInfo[]>;
    accounts(): Promise<MailAccount[]>;
    setDefault(id: string): Promise<MailAccount[]>;
    setDailyLimit(id: string, limit: number): Promise<MailAccount[]>;
    /** Checks the mailbox first and saves it only if it works (password accounts). */
    connect(input: MailConnectInput): Promise<MailAccount>;
    test(id: string): Promise<MailAccount>;
    signInOptions(): Promise<MailSignInOptions>;
    /** Sign in with Google (opens the browser, see also onSignInLink) or Microsoft (sends a code, see onSignInCode). Resolves when connected. */
    signIn(input: MailSignInInput): Promise<MailAccount>;
    cancelSignIn(): Promise<void>;
    onSignInCode(listener: (code: MailSignInCode) => void): () => void;
    /** Google only: the address of its page, to open in another browser on this PC. */
    onSignInLink(listener: (url: string) => void): () => void;
    /** A changed name takes back the approval of emails waiting to go out from this mailbox. */
    setSenderName(id: string, name: string): Promise<MailAccount[]>;
    /** Refused while it is sending. Leads and history stay; its approved emails wait for approval again. */
    remove(id: string): Promise<MailAccount[]>;
  };
  meetings: {
    settings(): Promise<MeetingSettings>;
    /** Every value is checked. "calendar" needs a mailbox with calendar permission (`mail.signIn` with `calendar: true`). */
    setSettings(settings: MeetingSettingsInput): Promise<MeetingSettings>;
    /** Free times in working hours (from the calendar when one is used). */
    slots(leadId?: string): Promise<MeetingSlot[]>;
    list(filter?: { leadId?: string }): Promise<MeetingList>;
    get(changeId: string): Promise<MeetingChange | null>;
    /** Prepares a booking (a move when the lead has a coming meeting). Nothing leaves. Replaces the lead's open proposal. */
    propose(input: MeetingProposalInput): Promise<MeetingChange>;
    /** Prepares a move of this meeting. Nothing leaves. */
    move(input: Omit<MeetingProposalInput, "leadId"> & { meetingId: string }): Promise<MeetingChange>;
    /** A new revision. A new time is also put into the texts where the old one stood. */
    update(input: MeetingEdit): Promise<MeetingChange>;
    /**
     * The one approval: the calendar first, then both emails through the send queue. Refused with a sentence (nothing
     * done) when something changed. A failed or unclear calendar call does not throw: see `parts.calendar`.
     */
    approve(changeId: string, revision: number): Promise<MeetingChange>;
    /** Drops a proposal, or an approved one whose calendar part did nothing. */
    reject(changeId: string): Promise<MeetingChange>;
    /**
     * Tries one missing part again. For an email ("lead" or "owner") pass that part's `revision` and `accountId` as the
     * owner saw them; it is refused when either changed, the meeting is not as it was, or its time has passed.
     */
    retry(changeId: string, part: MeetingPartName, revision?: number, accountId?: string | null): Promise<MeetingChange>;
    /** Looks in the calendar or mailbox for a part whose outcome is unknown. Changes nothing outside. */
    checkUnknown(changeId: string, part: MeetingPartName): Promise<MeetingChange>;
  };
};
