import { randomUUID } from "node:crypto";
import type { ComposeInput, DraftApproval, DraftEdit, DraftKind, DraftRef, DraftSaveApprove, DraftResult, DraftStatus, EmailDraft } from "@growmos/shared";
import { tx } from "../../db";
import { UserError } from "../../knowledge";
import type { AccountRow, MailAccounts } from "./accounts";
import { attachmentStamp, cleanAttachments, isBlocked, LIMITS, meetingEmailProblem, meetingUnderWay, newSendTime, outreachActive, parseWhen, text, type OutreachContext } from "./common";
import { MAX_FOLLOWUPS, type LeadRow, type Leads } from "./leads";

export type DraftRow = {
  id: string;
  lead_id: string;
  kind: DraftKind;
  to_email: string;
  to_name: string;
  subject: string;
  body: string;
  attachments: string;
  attachment_stamp: string | null;
  account_id: string | null;
  revision: number;
  approved_revision: number | null;
  status: DraftStatus;
  send_at: string;
  message_id: string | null;
  unsure_message_id: string | null;
  incoming_message_id: string | null;
  error: string | null;
  by_ai: number;
  sources: string | null;
  approved_at: string | null;
  attempted_at: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
  meeting_change_id: string | null;
  removed_account_id: string | null;
  to_owner: number;
};

type ViewRow = DraftRow & {
  lead_name: string;
  lead_company: string;
  lead_account_id: string | null;
  in_subject: string | null;
  in_body: string | null;
  in_at: string | null;
};

const VIEW = `SELECT d.*, l.name AS lead_name, l.company AS lead_company, l.account_id AS lead_account_id,
    i.subject AS in_subject, i.body AS in_body, i.created_at AS in_at
  FROM email_drafts d JOIN leads l ON l.id = d.lead_id
  LEFT JOIN lead_messages i ON i.id = d.incoming_message_id`;

const NEEDS_SOMETHING: DraftStatus[] = ["pending", "approved", "sending", "failed", "unknown"];
/** Not on its way yet, so the content can still be changed. */
const EDITABLE: DraftStatus[] = ["pending", "approved", "failed"];
const CHANGED = "This email changed since you saw it. Check it again.";
const MAILBOX_CHANGED = "The sending mailbox changed. Check it again.";
const locked = (status: DraftStatus) =>
  status === "sending" || status === "unknown"
    ? "This email is already being sent, so it can't be changed."
    : status === "sent"
      ? "This email was already sent."
      : "This email can't be changed any more.";

/** The subject of a later email in a conversation that began with `subject`. */
export const threadSubject = (subject: string) => (/^re:/i.test(subject) ? subject : `Re: ${subject}`);

const toDraft = (r: ViewRow, account: AccountRow | undefined): EmailDraft => ({
  sources: r.sources ? (JSON.parse(r.sources) as string[]) : [],
  warning: r.sources === "[]" ? "Written without anything from your knowledge: check the facts." : null,
  id: r.id,
  leadId: r.lead_id,
  leadName: r.lead_name,
  leadCompany: r.lead_company,
  meetingId: r.meeting_change_id,
  toOwner: r.to_owner === 1,
  kind: r.kind,
  // A notice goes to whichever mailbox sends it.
  to: r.to_owner && account && r.status !== "sent" ? account.email : r.to_email,
  toName: r.to_name,
  subject: r.subject,
  body: r.body,
  attachments: JSON.parse(r.attachments) as string[],
  accountId: account?.id ?? null,
  accountEmail: account?.email ?? null,
  chosenAccountId: r.account_id ?? r.removed_account_id ?? r.lead_account_id,
  revision: r.revision,
  status: r.status,
  sendAt: r.send_at,
  incoming: r.in_body === null ? null : { subject: r.in_subject ?? "", body: r.in_body, createdAt: r.in_at! },
  error: r.error,
  attemptedAt: r.attempted_at,
  sentAt: r.sent_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/** Why nothing may be sent to this lead with this kind of email, or null. Checked at approval and at send time. */
export function leadProblem(db: OutreachContext["db"], lead: LeadRow, kind: DraftKind): string | null {
  if (isBlocked(db, lead.email)) return `${lead.email} is on your do-not-contact list.`;
  if (lead.bounced_at) return "This address doesn't accept mail.";
  if (lead.status === "stopped") return "You stopped this lead.";
  if (lead.status === "not_interested") return "They said they are not interested.";
  if (lead.email_verified === 0) return "This address isn't verified, so it can't be emailed.";
  if (kind === "first" && lead.last_outbound_at) return "The first email was already sent.";
  if (kind === "followup") {
    // Stored messages too: a reply can be recorded while the lead shows something else.
    const answered = db
      .prepare("SELECT 1 FROM lead_messages WHERE lead_id = ? AND direction = 'in' AND coalesce(intent, '') NOT IN ('auto_reply', 'bounce')")
      .get(lead.id);
    if (answered || lead.status !== "sent") return "A follow-up only goes out while there is no reply.";
    const sent = db.prepare("SELECT count(*) AS n FROM lead_messages WHERE lead_id = ? AND direction = 'out' AND kind = 'followup'").get(lead.id);
    if ((sent as { n: number }).n >= MAX_FOLLOWUPS) return "Both follow-ups were already sent.";
  }
  return null;
}

/** Emails to leads. Nothing here sends: it only decides what the send queue may pick up. */
export class Drafts {
  /** Called when something may be due, so the queue does not wait for its next round. */
  onQueued: () => void = () => {};
  /** Why an approved email that is due has not gone out yet, or null. */
  holdReason: (draft: DraftRow) => string | null = () => null;

  constructor(
    private ctx: OutreachContext,
    private accounts: MailAccounts,
    private leads: Leads,
  ) {}

  row(id: string): DraftRow | undefined {
    return this.ctx.db.prepare("SELECT * FROM email_drafts WHERE id = ?").get(id) as DraftRow | undefined;
  }

  get(id: string): EmailDraft | null {
    const row = this.ctx.db.prepare(`${VIEW} WHERE d.id = ?`).get(id) as ViewRow | undefined;
    return row ? this.view(row) : null;
  }

  list(filter: { status?: DraftStatus | DraftStatus[]; leadId?: string } = {}): EmailDraft[] {
    const statuses = filter.status ? [filter.status].flat() : filter.leadId ? [] : NEEDS_SOMETHING;
    const where: string[] = [];
    const args: string[] = [];
    if (statuses.length) (where.push(`d.status IN (${statuses.map(() => "?").join(",")})`), args.push(...statuses));
    if (filter.leadId) (where.push("d.lead_id = ?"), args.push(filter.leadId));
    const rows = this.ctx.db
      .prepare(`${VIEW} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY d.created_at, d.rowid LIMIT 500`)
      .all(...args) as ViewRow[];
    return rows.map((r) => this.view(r));
  }

  /** A new email waiting for approval. The kind follows from the conversation unless given. */
  create(input: Parameters<Drafts["insert"]>[0]): EmailDraft {
    const id = this.insert(input);
    this.ctx.changed();
    return this.get(id)!;
  }

  /** Stores the email and tells nobody: for a caller that adds several in one transaction. */
  insert(input: {
    leadId: string;
    body: string;
    subject?: string;
    kind?: DraftKind;
    attachments?: string[];
    sendAt?: string;
    incomingMessageId?: string;
    /** Set when the AI wrote it. */
    ai?: { sources: string[]; tokensIn: number; tokensOut: number };
  }): string {
    const lead = this.leads.require(input.leadId);
    const kind: DraftKind = input.kind ?? (!lead.last_outbound_at ? "first" : this.leads.answered(lead.id) ? "reply" : "followup");
    const problem = leadProblem(this.ctx.db, lead, kind);
    if (problem) throw new UserError(problem);
    if (meetingUnderWay(this.ctx.db, lead.id)) throw new UserError("A meeting for this lead is being booked.");
    if (this.ctx.db.prepare("SELECT 1 FROM email_drafts WHERE lead_id = ? AND to_owner = 0 AND status IN ('pending', 'approved', 'sending', 'failed', 'unknown')").get(lead.id)) {
      throw new UserError("There is already an email waiting for this lead.");
    }
    let subject = text(input.subject, LIMITS.subject).replace(/\s+/g, " ");
    // Later emails stay in the same conversation.
    if (kind !== "first" && lead.subject) subject = threadSubject(lead.subject);
    const body = text(input.body, LIMITS.body);
    if (!subject) throw new UserError("The email needs a subject.");
    if (!body) throw new UserError("The email is empty.");
    const attachments = cleanAttachments(
      this.ctx.filesFolder,
      input.attachments ?? (kind === "first" ? (JSON.parse(lead.attachments) as string[]) : []),
    );
    const at = this.iso();
    const sendAt = input.sendAt ? (parseWhen(input.sendAt)?.toISOString() ?? at) : kind === "first" ? lead.send_at : at;
    const id = randomUUID();
    this.ctx.db
      .prepare(
        `INSERT INTO email_drafts (id, lead_id, kind, to_email, to_name, subject, body, attachments, account_id, send_at, incoming_message_id, created_at, updated_at,
           by_ai, sources, tokens_in, tokens_out) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id, lead.id, kind, lead.email, lead.name, subject, body, JSON.stringify(attachments), lead.account_id, sendAt, input.incomingMessageId ?? null, at, at,
        input.ai ? 1 : 0, input.ai ? JSON.stringify(input.ai.sources) : null, input.ai?.tokensIn ?? 0, input.ai?.tokensOut ?? 0,
      );
    return id;
  }

  /**
   * The owner's own new email: the lead and its first draft together, with `send` also the approval of exactly that
   * text and mailbox. A refusal leaves neither. The AI writer doesn't write for a lead that has a draft.
   */
  compose(input: ComposeInput): EmailDraft {
    if (!outreachActive(this.ctx.db)) throw new UserError("Turn on the Outreach plugin first.");
    const subject = text(input?.subject, LIMITS.subject).replace(/\s+/g, " ");
    if (!subject) throw new UserError("The email needs a subject.");
    if (!text(input.body, LIMITS.body)) throw new UserError("The email is empty.");
    const sendAt = newSendTime(input.sendAt, this.ctx.now()).toISOString();
    if (input.send && !this.accountFor(input.accountId, null)) throw new UserError("Connect a mail account first.");
    let id = "";
    tx(this.ctx.db, () => {
      const leadId = this.leads.insert({
        email: input.to,
        name: input.name,
        company: input.company,
        description: text(input.notes, LIMITS.description) || subject,
        sendAt,
        accountId: input.accountId ?? undefined,
        attachments: input.attachments,
        again: input.again === true,
        createdBy: "you",
      });
      const draft = this.create({ leadId, kind: "first", subject, body: input.body, attachments: input.attachments, sendAt });
      id = draft.id;
      if (input.send) this.applyApproval(draft.id, draft.revision, input.accountId, "pending");
    });
    this.ctx.changed();
    if (input.send) this.onQueued();
    return this.get(id)!;
  }

  /** Any change is a new revision and takes back the approval. */
  update(input: DraftEdit): EmailDraft {
    if (this.applyEdit(input)) this.ctx.changed();
    return this.get(input.id)!;
  }

  /** The edit and the approval of its result happen together, or neither does. */
  saveAndApprove(input: DraftSaveApprove): EmailDraft {
    tx(this.ctx.db, () => {
      this.applyEdit(input);
      const row = this.require(input.id);
      // A mailbox chosen in this edit is what the owner saw.
      const seen = input.accountId ?? input.seenAccountId;
      // Nothing changed on an approved one: it is already approved.
      if (row.status === "approved") {
        if (seen !== row.account_id) throw new UserError(MAILBOX_CHANGED);
        return;
      }
      this.applyApproval(row.id, row.revision, seen, row.status === "failed" ? "failed" : "pending");
    });
    this.ctx.changed();
    this.onQueued();
    return this.get(input.id)!;
  }

  /** Only the send time changes, so an approval stays. */
  reschedule(items: DraftRef[], sendAt: string): DraftResult[] {
    const when = newSendTime(sendAt, this.ctx.now()).toISOString();
    const results = this.each(items, (item) => {
      const row = this.require(item.id);
      if (row.status !== "pending" && row.status !== "approved") {
        throw new UserError(row.status === "failed" ? "Try this email again first." : locked(row.status));
      }
      if (row.revision !== item.revision) throw new UserError(CHANGED);
      // The same conditions the send queue uses: whoever comes first wins.
      const done = this.ctx.db
        .prepare("UPDATE email_drafts SET send_at = ?, updated_at = ? WHERE id = ? AND revision = ? AND status IN ('pending', 'approved')")
        .run(when, this.iso(), row.id, row.revision).changes;
      if (done !== 1) throw new UserError(CHANGED);
      // The lead shows the same time (kept as it is in the rare case another lead row of this address has it).
      if (row.kind === "first") this.ctx.db.prepare("UPDATE OR IGNORE leads SET send_at = ? WHERE id = ?").run(when, row.lead_id);
    });
    if (results.some((r) => r.ok)) {
      this.ctx.changed();
      this.onQueued();
    }
    return results;
  }

  /** The owner's approval of exactly this revision, to go out from the mailbox they saw. */
  approve(id: string, revision: number, accountId: string | null): EmailDraft {
    return this.queue(id, revision, accountId, "pending");
  }

  /** A failed email (nothing left the PC): the owner's click approves it again. */
  retry(id: string, revision: number, accountId: string | null): EmailDraft {
    return this.queue(id, revision, accountId, "failed");
  }

  approveMany(items: DraftApproval[]): DraftResult[] {
    return this.each(items, (item) => void this.approve(item.id, item.revision, item.accountId));
  }

  skip(id: string, revision: number): EmailDraft {
    const row = this.require(id);
    if (!EDITABLE.includes(row.status)) throw new UserError("This email can't be skipped any more.");
    if (row.revision !== revision) throw new UserError(CHANGED);
    const at = this.iso();
    tx(this.ctx.db, () => {
      this.ctx.db.prepare("UPDATE email_drafts SET status = 'skipped', updated_at = ? WHERE id = ? AND status = ?").run(at, id, row.status);
      // A skipped follow-up counts, so the same one is not written again at once.
      if (row.kind === "followup") {
        this.ctx.db
          .prepare("UPDATE leads SET followups_sent = followups_sent + 1, last_outbound_at = ?, updated_at = ? WHERE id = ?")
          .run(at, at, row.lead_id);
      }
    });
    this.ctx.changed();
    return this.get(id)!;
  }

  /** While the plugin is off, approved emails wait for a new approval. */
  holdIfInactive() {
    if (outreachActive(this.ctx.db)) return;
    const n = this.ctx.db
      .prepare("UPDATE email_drafts SET status = 'pending', approved_revision = NULL, updated_at = ? WHERE status = 'approved'")
      .run(this.iso()).changes;
    if (n) this.ctx.changed();
  }

  /**
   * The account that would send: the one chosen on the draft, else the lead's, else the default one. Undefined when
   * that one doesn't work: a chosen account is never swapped for another.
   */
  private accountFor(draftAccount: string | null, leadAccount: string | null): AccountRow | undefined {
    const chosen = draftAccount ?? leadAccount;
    const account = chosen ? this.accounts.row(chosen) : this.accounts.defaultRow();
    return account?.status === "ok" ? account : undefined;
  }

  private view(r: ViewRow): EmailDraft {
    // An approved one is pinned: if that account is gone, nothing else sends it.
    if (r.status === "approved") {
      const draft = toDraft(r, r.account_id ? this.accountFor(r.account_id, null) : undefined);
      const held = r.send_at <= this.iso() && outreachActive(this.ctx.db) ? this.holdReason(r) : null;
      return held ? { ...draft, warning: held } : draft;
    }
    if (r.status === "pending" || r.status === "failed") return toDraft(r, this.accountFor(r.account_id, r.lead_account_id));
    // Past approval: the account it went (or was to go) from, working or not.
    return toDraft(r, r.account_id ? this.accounts.row(r.account_id) : undefined);
  }

  private each<T extends { id: string }>(items: T[], fn: (item: T) => void): DraftResult[] {
    return (Array.isArray(items) ? items : []).map((item) => {
      try {
        fn(item);
        return { id: item.id, ok: true, error: null };
      } catch (err) {
        if (!(err instanceof UserError)) console.error("[outreach] email change failed", err);
        return { id: item.id, ok: false, error: err instanceof UserError ? err.message : "Something went wrong. Please try again." };
      }
    });
  }

  /** Returns false when nothing changed. */
  private applyEdit(input: DraftEdit): boolean {
    const row = this.require(input.id);
    if (!EDITABLE.includes(row.status)) throw new UserError(locked(row.status));
    if (row.revision !== input.revision) throw new UserError(CHANGED);
    const subject = input.subject === undefined ? row.subject : text(input.subject, LIMITS.subject).replace(/\s+/g, " ");
    const body = input.body === undefined ? row.body : text(input.body, LIMITS.body);
    const toName = input.toName === undefined ? row.to_name : text(input.toName, LIMITS.name).replace(/\s+/g, " ");
    if (!subject) throw new UserError("The email needs a subject.");
    if (!body) throw new UserError("The email is empty.");
    const attachments =
      input.attachments === undefined ? row.attachments : JSON.stringify(cleanAttachments(this.ctx.filesFolder, input.attachments));
    if (input.accountId !== undefined && !this.accounts.row(input.accountId)) throw new UserError("That mail account isn't connected.");
    const accountId = input.accountId ?? row.account_id;
    const to = row.to_owner && input.accountId ? this.accounts.row(input.accountId)!.email : row.to_email;
    if (subject === row.subject && body === row.body && toName === row.to_name && attachments === row.attachments && accountId === row.account_id) {
      return false;
    }
    const done = this.ctx.db
      .prepare(
        `UPDATE email_drafts SET subject = ?, body = ?, to_name = ?, attachments = ?, account_id = ?, to_email = ?, revision = revision + 1,
           approved_revision = NULL, status = 'pending', message_id = NULL, error = NULL, by_ai = 0, updated_at = ?
         WHERE id = ? AND revision = ? AND status = ?`,
      )
      .run(subject, body, toName, attachments, accountId, to, this.iso(), row.id, row.revision, row.status).changes;
    if (done !== 1) throw new UserError(CHANGED);
    return true;
  }

  private queue(id: string, revision: number, seen: string | null, from: "pending" | "failed"): EmailDraft {
    tx(this.ctx.db, () => this.applyApproval(id, revision, seen, from));
    this.ctx.changed();
    this.onQueued();
    return this.get(id)!;
  }

  private applyApproval(id: string, revision: number, seen: string | null, from: "pending" | "failed") {
    const row = this.require(id);
    if (row.status !== from) {
      throw new UserError(from === "failed" ? "Only a failed email can be tried again." : "This email isn't waiting for approval.");
    }
    if (row.revision !== revision) throw new UserError(CHANGED);
    if (!outreachActive(this.ctx.db)) throw new UserError("Turn on the Outreach plugin first.");
    const lead = this.leads.require(row.lead_id);
    const problem = row.to_owner ? null : leadProblem(this.ctx.db, lead, row.kind);
    if (problem) throw new UserError(problem);
    const stale = meetingEmailProblem(this.ctx.db, row, this.ctx.now(), from === "failed" ? "again" : "approve");
    if (stale) throw new UserError(stale);
    const account = this.accountFor(row.account_id, lead.account_id);
    if (!account) throw new UserError("Connect a mail account first.");
    if (account.id !== seen) throw new UserError(MAILBOX_CHANGED);
    const stamp = attachmentStamp(this.ctx.filesFolder, JSON.parse(row.attachments) as string[]);
    const at = this.iso();
    const done = this.ctx.db
      .prepare(
        `UPDATE email_drafts SET status = 'approved', approved_revision = revision, account_id = ?, to_email = ?, attachment_stamp = ?, approved_at = ?,
           error = NULL, updated_at = ? WHERE id = ? AND status = ? AND revision = ?`,
      )
      .run(account.id, row.to_owner ? account.email : row.to_email, stamp, at, at, id, from, revision).changes;
    if (done !== 1) throw new UserError(CHANGED);
  }

  private require(id: string): DraftRow {
    const row = this.row(id);
    if (!row) throw new UserError("That email no longer exists.");
    return row;
  }

  private iso() {
    return this.ctx.now().toISOString();
  }
}
