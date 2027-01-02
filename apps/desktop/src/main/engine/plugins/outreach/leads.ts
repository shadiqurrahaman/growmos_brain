import { randomUUID } from "node:crypto";
import type { DoNotContact, DoNotContactReason, DraftKind, DraftStatus, Lead, LeadFilter, LeadList, LeadMessage, LeadStatus, NewLead, ReplyIntent } from "@growmos/shared";
import { tx } from "../../db";
import { UserError } from "../../knowledge";
import type { MailAccounts } from "./accounts";
import { cleanAttachments, cleanEmail, EMAIL_PATTERN, isBlocked, LIMITS, newSendTime, parseWhen, text, type OutreachContext } from "./common";

export type LeadRow = {
  id: string;
  account_id: string | null;
  email: string;
  name: string;
  company: string;
  description: string;
  attachments: string;
  send_at: string;
  status: LeadStatus;
  subject: string | null;
  thread_key: string | null;
  last_message_id: string | null;
  followups_sent: number;
  last_outbound_at: string | null;
  error: string | null;
  meeting_at: string | null;
  meeting_link: string | null;
  source_url: string | null;
  email_verified: number | null;
  bounced_at: string | null;
  write_error: string | null;
  write_tries: number;
  write_asked: number;
  /** The template its first email was asked with (JSON), or null: the AI writes all of it. */
  write_template: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

type ListRow = LeadRow & {
  account_email: string | null;
  last_at: string | null;
  draft_id: string | null;
  draft_kind: DraftKind | null;
  draft_status: DraftStatus | null;
  blocked: number;
  reply_body: string | null;
  intent: ReplyIntent | null;
  summary: string | null;
  preferred_time: string | null;
  from_email: string | null;
};

/** Leads where "stop" makes sense: something could still be sent. */
export const STOPPABLE: LeadStatus[] = ["scheduled", "sending", "sent", "replied", "meeting_booked", "failed"];

/** Emails that are not on their way yet, so they can still be dropped. */
export const DROPPABLE = "('pending', 'approved', 'failed')";

const FROM = `FROM leads l
  LEFT JOIN mail_accounts m ON m.id = l.account_id
  LEFT JOIN (SELECT lead_id, max(created_at) AS last_at FROM lead_messages GROUP BY lead_id) act ON act.lead_id = l.id
  LEFT JOIN email_drafts d ON d.lead_id = l.id AND d.to_owner = 0 AND d.status IN ('pending', 'approved', 'sending', 'failed', 'unknown')
  LEFT JOIN lead_messages r ON r.id = (SELECT id FROM lead_messages WHERE lead_id = l.id AND direction = 'in'
    ORDER BY coalesce(intent, '') = 'auto_reply', created_at DESC, rowid DESC LIMIT 1)`;
const COLUMNS = `l.*, m.email AS account_email, act.last_at, d.id AS draft_id, d.kind AS draft_kind, d.status AS draft_status,
  EXISTS (SELECT 1 FROM do_not_contact n WHERE n.email = l.email) AS blocked,
  r.body AS reply_body, r.intent, r.summary, r.preferred_time, r.from_email`;

const SORTS = {
  activity: "act.last_at IS NULL, act.last_at DESC, l.send_at, l.rowid",
  name: "lower(CASE WHEN l.name = '' THEN l.email ELSE l.name END)",
  send: "l.send_at DESC, l.rowid DESC",
  status: "l.status, act.last_at IS NULL, act.last_at DESC",
};

export type AddLead = NewLead & { createdBy: string; sourceUrl?: string; emailVerified?: boolean };

export type IncomingLeadMessage = {
  providerMessageId: string;
  messageId: string;
  subject: string;
  body: string;
  receivedAt: string;
  intent?: string;
  threadKey?: string | null;
  /** The mailbox it arrived in; the lead's own when not given. */
  accountId?: string;
  /** Who wrote it. */
  fromEmail?: string;
};

const INTENTS: ReplyIntent[] = ["meeting", "question", "not_interested", "auto_reply", "bounce", "other"];
const WROTE_AGAIN = "They wrote again: check it before sending.";
const AUTO_REPLY_NOTE = "Automatic reply received: check it.";
export const MAX_FOLLOWUPS = 2;
/** Where a mail server reports that an address doesn't accept mail. */
const MAIL_SERVER = /^(mailer-daemon|postmaster)@/i;

/** The line shown with the newest reply. */
function notice(r: ListRow): string | null {
  if (r.reply_body === null) return null;
  if (r.reply_body === "") return "Read it in your mailbox.";
  if (!r.from_email || r.from_email === r.email || r.intent === "auto_reply" || r.intent === "bounce") return null;
  return `Answered by ${r.from_email}.`;
}

export type Classified = {
  intent: string;
  askedToStop: boolean;
  preferredTime: string | null;
  summary: string;
  tokensIn: number;
  tokensOut: number;
};

/** What storing a reply changed. */
type Undo = { status: LeadStatus; cancelled: string[]; touched: string[] };

export const toLead = (r: ListRow, writingId: string | null = null): Lead => ({
  intent: r.intent,
  summary: r.summary,
  preferredTime: r.preferred_time,
  notice: notice(r),
  writing: writingId === r.id ? "writing" : r.write_error ? "failed" : r.write_asked ? "waiting" : null,
  writeError: r.write_error,
  id: r.id,
  email: r.email,
  name: r.name,
  company: r.company,
  description: r.description,
  status: r.status,
  accountId: r.account_id,
  accountEmail: r.account_email,
  attachments: JSON.parse(r.attachments) as string[],
  sendAt: r.send_at,
  subject: r.subject,
  followupsSent: r.followups_sent,
  lastOutboundAt: r.last_outbound_at,
  lastActivityAt: r.last_at,
  error: r.error,
  meetingAt: r.meeting_at,
  meetingLink: r.meeting_link,
  sourceUrl: r.source_url,
  emailVerified: r.email_verified === null ? null : r.email_verified === 1,
  createdBy: r.created_by,
  blocked: r.blocked === 1,
  openDraft: r.draft_id ? { id: r.draft_id, kind: r.draft_kind!, status: r.draft_status! } : null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/** Leads, their conversation, and the do-not-contact list. */
export class Leads {
  /** A lead has no written email yet: the AI writer hooks in here (it creates a draft that still needs approval). */
  onNeedsEmail: (leadId: string) => void = () => {};
  /** The lead the writer works on right now. */
  writingId: () => string | null = () => null;

  constructor(
    private ctx: OutreachContext,
    private accounts: MailAccounts,
  ) {}

  row(id: string): LeadRow | undefined {
    return this.ctx.db.prepare("SELECT * FROM leads WHERE id = ?").get(id) as LeadRow | undefined;
  }

  require(id: string): LeadRow {
    const row = this.row(id);
    if (!row) throw new UserError("That lead no longer exists.");
    return row;
  }

  get(id: string): Lead | null {
    const row = this.ctx.db.prepare(`SELECT ${COLUMNS} ${FROM} WHERE l.id = ?`).get(id) as ListRow | undefined;
    return row ? toLead(row, this.writingId()) : null;
  }

  /** The status of the newest lead with this address, or null. */
  lastStatus(email: string): LeadStatus | null {
    const r = this.ctx.db.prepare("SELECT status FROM leads WHERE email = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(cleanEmail(email)) as
      | { status: LeadStatus }
      | undefined;
    return r?.status ?? null;
  }

  list(filter: LeadFilter = {}): LeadList {
    const where: string[] = [];
    const args: string[] = [];
    if (filter.status) (where.push("l.status = ?"), args.push(filter.status));
    if (filter.accountId) (where.push("l.account_id = ?"), args.push(filter.accountId));
    // The same things Home and the badge count: emails of any kind, meeting proposals, and a calendar part in trouble.
    if (filter.attention) {
      where.push(`(l.status = 'failed'
        OR EXISTS (SELECT 1 FROM email_drafts x WHERE x.lead_id = l.id AND x.status IN ('pending', 'failed', 'unknown'))
        OR EXISTS (SELECT 1 FROM meeting_changes c WHERE c.lead_id = l.id AND (c.status = 'proposed'
          OR (c.status = 'approved' AND c.lead_draft_id IS NULL AND c.cal_state IN ('failed', 'unknown')))))`);
    }
    const q = text(filter.query, 200).toLowerCase();
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
      where.push("(" + ["l.email", "l.name", "l.company", "l.description"].map((c) => `lower(${c}) LIKE ? ESCAPE '\\'`).join(" OR ") + ")");
      args.push(like, like, like, like);
    }
    const sql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const perPage = Math.max(1, Math.min(Math.trunc(filter.perPage ?? 50) || 50, 500));
    const page = Math.max(1, Math.trunc(filter.page ?? 1) || 1);
    const total = (this.ctx.db.prepare(`SELECT count(*) AS n ${FROM} ${sql}`).get(...args) as { n: number }).n;
    const order = SORTS[filter.sort ?? "activity"] ?? SORTS.activity;
    const rows = this.ctx.db
      .prepare(`SELECT ${COLUMNS} ${FROM} ${sql} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...args, perPage, (page - 1) * perPage) as ListRow[];
    const writing = this.writingId();
    return { leads: rows.map((r) => toLead(r, writing)), total };
  }

  messages(leadId: string): LeadMessage[] {
    const rows = this.ctx.db.prepare("SELECT * FROM lead_messages WHERE lead_id = ? ORDER BY created_at, rowid").all(leadId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      direction: r.direction as "in" | "out",
      kind: String(r.kind),
      subject: String(r.subject),
      body: String(r.body),
      intent: r.intent == null ? null : (String(r.intent) as ReplyIntent),
      summary: r.summary == null ? null : String(r.summary),
      preferredTime: r.preferred_time == null ? null : String(r.preferred_time),
      fromEmail: r.direction === "in" ? String(r.from_email ?? "") : null,
      createdAt: String(r.created_at),
    }));
  }

  /** Checks everything, then stores one lead. Every way of adding a lead goes through here. */
  add(input: AddLead): Lead {
    const id = this.insert(input);
    this.needsEmail(id);
    this.ctx.changed();
    return this.get(id)!;
  }

  /** Stores the lead and tells nobody: for a caller that adds several in one transaction. */
  insert(input: AddLead): string {
    const email = cleanEmail(input?.email);
    if (!EMAIL_PATTERN.test(email)) throw new UserError(`"${email.slice(0, 80)}" isn't a valid email address.`);
    if (isBlocked(this.ctx.db, email)) throw new UserError(`${email} is on your do-not-contact list.`);
    const description = text(input.description, LIMITS.description);
    if (!description) throw new UserError("Add a few words about them.");
    if (!input.again && this.lastStatus(email)) throw new UserError(`${email} is already a lead.`);
    const attachments = cleanAttachments(this.ctx.filesFolder, input.attachments);
    if (input.accountId && !this.accounts.row(input.accountId)) throw new UserError("That mail account isn't connected.");
    const now = this.ctx.now();
    const sendAt = (parseWhen(input.sendAt) ?? now).toISOString();
    if (this.ctx.db.prepare("SELECT 1 FROM leads WHERE email = ? AND send_at = ?").get(email, sendAt)) {
      throw new UserError(`${email} is already a lead with this send time.`);
    }
    const id = randomUUID();
    const at = now.toISOString();
    this.ctx.db
      .prepare(
        `INSERT INTO leads (id, account_id, email, name, company, description, attachments, send_at, source_url, email_verified,
           created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.accountId || null,
        email,
        text(input.name, LIMITS.name),
        text(input.company, LIMITS.company),
        description,
        JSON.stringify(attachments),
        sendAt,
        input.sourceUrl ?? null,
        input.emailVerified === undefined ? null : input.emailVerified ? 1 : 0,
        input.createdBy,
        at,
        at,
      );
    return id;
  }

  update(input: { id: string; name?: string; company?: string; description?: string; sendAt?: string }): Lead {
    const row = this.require(input.id);
    const description = input.description === undefined ? row.description : text(input.description, LIMITS.description);
    if (!description) throw new UserError("Add a few words about them.");
    // The time it already has (to the minute) is no change, even when it has passed.
    const minute = (d: Date) => Math.floor(d.getTime() / 60_000);
    const given = input.sendAt === undefined ? null : parseWhen(input.sendAt);
    const unchanged = input.sendAt === undefined || (given !== null && minute(given) === minute(new Date(row.send_at)));
    const sendAt = unchanged ? row.send_at : newSendTime(input.sendAt, this.ctx.now()).toISOString();
    tx(this.ctx.db, () => {
      if (sendAt !== row.send_at) {
        if (this.ctx.db.prepare("SELECT 1 FROM leads WHERE email = ? AND send_at = ? AND id != ?").get(row.email, sendAt, row.id)) {
          throw new UserError(`${row.email} is already a lead with this send time.`);
        }
        // A new time keeps an approval: the email itself is the same.
        this.ctx.db
          .prepare(`UPDATE email_drafts SET send_at = ? WHERE lead_id = ? AND kind = 'first' AND status IN ${DROPPABLE}`)
          .run(sendAt, row.id);
      }
      this.ctx.db
        .prepare("UPDATE leads SET name = ?, company = ?, description = ?, send_at = ?, updated_at = ? WHERE id = ?")
        .run(
          input.name === undefined ? row.name : text(input.name, LIMITS.name),
          input.company === undefined ? row.company : text(input.company, LIMITS.company),
          description,
          sendAt,
          this.iso(),
          row.id,
        );
    });
    this.ctx.changed();
    return this.get(row.id)!;
  }

  /** No more emails to these leads' addresses. */
  stop(ids: string[]): number {
    let stopped = 0;
    tx(this.ctx.db, () => {
      for (const id of ids) {
        const row = this.row(id);
        if (!row || !STOPPABLE.includes(row.status)) continue;
        this.ctx.db.prepare("UPDATE leads SET status = 'stopped', updated_at = ? WHERE id = ?").run(this.iso(), id);
        this.addBlock(row.email, "stopped");
        stopped++;
      }
    });
    if (stopped) this.ctx.changed();
    return stopped;
  }

  /** Lifts the owner's stop. An address that said no stays blocked. */
  resume(ids: string[]): number {
    const resumed: string[] = [];
    tx(this.ctx.db, () => {
      for (const id of ids) {
        const row = this.row(id);
        if (!row || row.status !== "stopped") continue;
        if (this.ctx.db.prepare("SELECT 1 FROM do_not_contact WHERE email = ? AND reason != 'stopped'").get(row.email)) continue;
        const meeting = this.ctx.db.prepare("SELECT 1 FROM meetings WHERE lead_id = ? AND status = 'booked' AND end_at > ?").get(id, this.iso());
        const status: LeadStatus = row.bounced_at
          ? "failed"
          : meeting
            ? "meeting_booked"
            : this.answered(id)
              ? "replied"
              : row.last_outbound_at
                ? "sent"
                : "scheduled";
        this.ctx.db.prepare("UPDATE leads SET status = ?, error = NULL, updated_at = ? WHERE id = ?").run(status, this.iso(), id);
        this.ctx.db.prepare("DELETE FROM do_not_contact WHERE email = ? AND reason = 'stopped'").run(row.email);
        resumed.push(id);
      }
    });
    for (const id of resumed) if (this.require(id).status === "scheduled") this.needsEmail(id);
    if (resumed.length) this.ctx.changed();
    return resumed.length;
  }

  /** The mailboxes this lead was emailed from. */
  emailedFrom(leadId: string): string[] {
    const rows = this.ctx.db
      .prepare("SELECT DISTINCT account_id FROM lead_messages WHERE lead_id = ? AND direction = 'out' AND account_id IS NOT NULL")
      .all(leadId) as { account_id: string }[];
    return rows.map((r) => r.account_id);
  }

  followupsSent(leadId: string): number {
    const r = this.ctx.db.prepare("SELECT count(*) AS n FROM lead_messages WHERE lead_id = ? AND direction = 'out' AND kind = 'followup'").get(leadId);
    return (r as { n: number }).n;
  }

  /** Whether they wrote to us, automatic replies and delivery failures not counted; with `since`, only from that moment on. */
  answered(leadId: string, since = ""): boolean {
    return Boolean(
      this.ctx.db
        .prepare(
          "SELECT 1 FROM lead_messages WHERE lead_id = ? AND direction = 'in' AND coalesce(intent, '') NOT IN ('auto_reply', 'bounce') AND created_at >= ?",
        )
        .get(leadId, since),
    );
  }

  block(email: string, reason: DoNotContactReason = "owner") {
    const clean = cleanEmail(email);
    if (!EMAIL_PATTERN.test(clean)) throw new UserError("Enter a valid email address.");
    tx(this.ctx.db, () => this.addBlock(clean, reason));
    this.ctx.changed();
  }

  unblock(email: string) {
    this.ctx.db.prepare("DELETE FROM do_not_contact WHERE email = ?").run(cleanEmail(email));
    this.ctx.changed();
  }

  doNotContact(): DoNotContact[] {
    const rows = this.ctx.db.prepare("SELECT email, reason, created_at FROM do_not_contact ORDER BY created_at DESC, email").all() as {
      email: string;
      reason: DoNotContactReason;
      created_at: string;
    }[];
    const out = new Map<string, DoNotContact>();
    for (const r of rows) {
      const e = out.get(r.email) ?? { email: r.email, reasons: [], createdAt: r.created_at };
      e.reasons.push(r.reason);
      out.set(r.email, e);
    }
    return [...out.values()];
  }

  /** The lead said no (or asked to stop): the address is blocked for good. */
  markNotInterested(id: string, reason: "not_interested" | "asked_to_stop" = "not_interested") {
    const row = this.require(id);
    tx(this.ctx.db, () => {
      this.ctx.db.prepare("UPDATE leads SET status = 'not_interested', updated_at = ? WHERE id = ?").run(this.iso(), id);
      this.addBlock(row.email, reason);
    });
    this.ctx.changed();
  }

  /**
   * Stores an email the lead sent (the inbox step calls this). No AI is involved. Follow-ups are dropped, and an
   * approval given before this message no longer counts. Returns false when it was already stored.
   */
  recordIncoming(leadId: string, m: IncomingLeadMessage): boolean {
    const row = this.require(leadId);
    const time = new Date(m.receivedAt);
    const received = Number.isNaN(time.getTime()) ? this.iso() : time.toISOString();
    let added = false;
    tx(this.ctx.db, () => {
      // The same email can come back under another provider id: its Message-ID gives it away.
      const known = this.ctx.db
        .prepare("SELECT 1 FROM lead_messages WHERE lead_id = ? AND direction = 'in' AND (provider_message_id = ? OR message_id = ?)")
        .get(leadId, m.providerMessageId, m.messageId || null);
      if (known) return;
      const messageRow = randomUUID();
      const current = this.require(leadId);
      // Stored first, read by the AI afterwards. Nothing is written for a lead that is stopped or blocked.
      const read =
        m.intent === undefined &&
        m.body.trim() !== "" &&
        current.status !== "stopped" &&
        current.status !== "not_interested" &&
        !current.bounced_at &&
        !isBlocked(this.ctx.db, current.email);
      this.ctx.db
        .prepare(
          `INSERT INTO lead_messages (id, lead_id, account_id, thread_key, from_email, direction, kind, provider_message_id, message_id, subject, body,
             intent, step, created_at) VALUES (?, ?, ?, ?, ?, 'in', 'reply', ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          messageRow, leadId, m.accountId ?? row.account_id, m.threadKey ?? null, cleanEmail(m.fromEmail ?? row.email),
          m.providerMessageId, m.messageId || null, m.subject, m.body, m.intent ?? null, read ? "classify" : null, received,
        );
      added = true;
      // A proposal the owner has not approved yet: they read this first.
      if (m.intent !== "auto_reply" && m.intent !== "bounce") {
        this.ctx.db
          .prepare("UPDATE meeting_changes SET revision = revision + 1, note = ?, updated_at = ? WHERE lead_id = ? AND status = 'proposed'")
          .run("They wrote again. Read it before approving.", this.iso(), leadId);
      }
      // New mail: the writer may try this lead again.
      this.ctx.db.prepare("UPDATE leads SET write_error = NULL, write_tries = 0, write_after = NULL WHERE id = ?").run(leadId);
      if (m.intent === "auto_reply") return;
      const at = this.iso();
      const ids = (sql: string) => (this.ctx.db.prepare(sql).all(leadId) as { id: string }[]).map((r) => r.id);
      const undo: Undo = {
        status: current.status,
        cancelled: ids(`SELECT id FROM email_drafts WHERE lead_id = ? AND kind = 'followup' AND status IN ${DROPPABLE}`),
        touched: ids(`SELECT id FROM email_drafts WHERE lead_id = ? AND to_owner = 0 AND kind != 'followup' AND status IN ${DROPPABLE}`),
      };
      this.ctx.db.prepare("UPDATE lead_messages SET undo = ? WHERE id = ?").run(JSON.stringify(undo), messageRow);
      this.ctx.db
        // A second delivery failure of an address that doesn't accept mail is no reply.
        .prepare(
          "UPDATE leads SET status = 'replied', updated_at = ? WHERE id = ? AND status IN ('scheduled', 'sending', 'sent', 'failed') AND bounced_at IS NULL",
        )
        .run(at, leadId);
      // Our answer goes under their newest message (mail can arrive out of order).
      const newer = this.ctx.db.prepare("SELECT 1 FROM lead_messages WHERE lead_id = ? AND created_at > ?").get(leadId, received);
      this.ctx.db
        .prepare("UPDATE leads SET last_message_id = coalesce(?, last_message_id), thread_key = coalesce(thread_key, ?) WHERE id = ?")
        .run(newer ? null : m.messageId || null, m.threadKey ?? null, leadId);
      // Our answer goes from the mailbox they wrote to.
      if (!newer && m.accountId && m.accountId !== current.account_id) {
        this.ctx.db.prepare("UPDATE leads SET account_id = ?, thread_key = ? WHERE id = ?").run(m.accountId, m.threadKey ?? null, leadId);
      }
      this.ctx.db
        .prepare(`UPDATE email_drafts SET status = 'cancelled', updated_at = ? WHERE lead_id = ? AND kind = 'followup' AND status IN ${DROPPABLE}`)
        .run(at, leadId);
      this.ctx.db
        .prepare(
          `UPDATE email_drafts SET status = 'pending', revision = revision + 1, approved_revision = NULL, message_id = NULL,
             error = 'They wrote again: check it before sending.', updated_at = ? WHERE lead_id = ? AND to_owner = 0 AND status IN ${DROPPABLE}`,
        )
        .run(at, leadId);
    });
    if (added) this.ctx.changed();
    return added;
  }

  /** Nothing is left to read or answer for this lead. */
  clearSteps(leadId: string) {
    this.ctx.db.prepare("UPDATE lead_messages SET step = NULL WHERE lead_id = ?").run(leadId);
  }

  /** What the AI says a received email is, and what follows from it. */
  classified(messageId: string, c: Classified) {
    tx(this.ctx.db, () => {
      const m = this.ctx.db.prepare("SELECT lead_id, undo, from_email FROM lead_messages WHERE id = ? AND step = 'classify'").get(messageId) as
        | { lead_id: string; undo: string | null; from_email: string | null }
        | undefined;
      if (!m) return;
      const from = m.from_email ?? "";
      const theirs = !from || from === this.require(m.lead_id).email;
      let intent = (INTENTS as string[]).includes(c.intent) ? (c.intent as ReplyIntent) : "other";
      // "Don't email me" wins over what else the mail seems to be; where the two contradict, the owner decides.
      if (c.askedToStop) intent = intent === "auto_reply" || intent === "bounce" ? "other" : "not_interested";
      if (intent === "bounce" && !MAIL_SERVER.test(from)) intent = "other";
      // Only the lead themself can say no for their address.
      if (intent === "not_interested" && !theirs) intent = "other";
      const answer = intent === "meeting" || intent === "question" || intent === "other";
      this.ctx.db
        .prepare("UPDATE lead_messages SET intent = ?, summary = ?, preferred_time = ?, tokens_in = ?, tokens_out = ?, step = ? WHERE id = ?")
        .run(intent, c.summary, c.preferredTime, c.tokensIn, c.tokensOut, answer ? "answer" : null, messageId);
      if (intent === "auto_reply") this.takeBack(m.lead_id, m.undo ? (JSON.parse(m.undo) as Undo) : null);
      else if (intent === "not_interested") this.markNotInterested(m.lead_id, c.askedToStop ? "asked_to_stop" : "not_interested");
      else if (intent === "bounce") this.bounced(m.lead_id);
    });
    this.ctx.changed();
  }

  /** An automatic reply is no reply: the lead waits again and follow-ups go on. Approvals stay taken back. */
  private takeBack(leadId: string, undo: Undo | null) {
    const at = this.iso();
    const last = this.ctx.db
      .prepare(
        `SELECT message_id FROM lead_messages WHERE lead_id = ? AND message_id IS NOT NULL AND coalesce(intent, '') NOT IN ('auto_reply', 'bounce')
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(leadId) as { message_id: string } | undefined;
    this.ctx.db.prepare("UPDATE leads SET last_message_id = ? WHERE id = ?").run(last?.message_id ?? null, leadId);
    if (!undo || this.answered(leadId)) return;
    const row = this.require(leadId);
    if (row.status === "replied") {
      const status: LeadStatus = row.last_outbound_at ? "sent" : undo.status === "replied" ? "scheduled" : undo.status;
      this.ctx.db.prepare("UPDATE leads SET status = ?, updated_at = ? WHERE id = ?").run(status, at, leadId);
    }
    for (const id of undo.touched) {
      this.ctx.db.prepare("UPDATE email_drafts SET error = NULL WHERE id = ? AND status = 'pending' AND error = ?").run(id, WROTE_AGAIN);
    }
    if (isBlocked(this.ctx.db, row.email)) return;
    for (const id of undo.cancelled) {
      if (this.ctx.db.prepare("SELECT 1 FROM email_drafts WHERE lead_id = ? AND to_owner = 0 AND status IN ('pending', 'approved', 'sending', 'failed', 'unknown')").get(leadId)) break;
      this.ctx.db
        .prepare(
          `UPDATE email_drafts SET status = 'pending', revision = revision + 1, approved_revision = NULL, message_id = NULL, error = ?, updated_at = ?
           WHERE id = ? AND status = 'cancelled'`,
        )
        .run(AUTO_REPLY_NOTE, at, id);
    }
  }

  /** The address doesn't accept mail: nothing more for this lead (the address is not on the do-not-contact list). */
  private bounced(leadId: string) {
    const at = this.iso();
    this.ctx.db
      .prepare(
        `UPDATE leads SET bounced_at = ?, updated_at = ?,
           status = CASE WHEN status IN ('stopped', 'not_interested') THEN status ELSE 'failed' END, error = ? WHERE id = ?`,
      )
      .run(at, at, "This address doesn't accept mail.", leadId);
    this.ctx.db
      .prepare(`UPDATE email_drafts SET status = 'cancelled', updated_at = ? WHERE lead_id = ? AND to_owner = 0 AND status IN ${DROPPABLE}`)
      .run(at, leadId);
    this.clearSteps(leadId);
  }

  private addBlock(email: string, reason: DoNotContactReason) {
    const at = this.iso();
    this.ctx.db.prepare("INSERT OR IGNORE INTO do_not_contact (email, reason, created_at) VALUES (?, ?, ?)").run(email, reason, at);
    this.ctx.db
      .prepare(`UPDATE email_drafts SET status = 'cancelled', updated_at = ? WHERE to_email = ? AND to_owner = 0 AND status IN ${DROPPABLE}`)
      .run(at, email);
  }

  needsEmail(id: string) {
    try {
      this.onNeedsEmail(id);
    } catch (err) {
      console.error("[outreach] writing hook failed", err);
    }
  }

  private iso() {
    return this.ctx.now().toISOString();
  }
}
