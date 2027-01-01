import { randomUUID } from "node:crypto";
import type { EmailDraft } from "@growmos/shared";
import { tx } from "../../db";
import { UserError } from "../../knowledge";
import { LoginError } from "./mail/errors";
import { SendError, type MailProvider, type OutgoingEmail, type SentEmail } from "./mail/types";
import type { AccountRow, MailAccounts } from "./accounts";
import { attachmentPath, attachmentStamp, meetingEmailProblem, meetingUnderWay, outreachActive, type OutreachContext } from "./common";
import { leadProblem, type DraftRow, type Drafts } from "./drafts";
import type { LeadRow, Leads } from "./leads";

const MAX_PER_RUN = 20;
const SEND_EVERY_MS = 60_000;
const CHECK_UNKNOWN_EVERY_MS = 10 * 60_000;
const QUIT_WAIT_MS = 30_000;
const UNSURE = "It may or may not have been sent. Check your Sent folder.";

type Claimed = { draft: DraftRow; account: AccountRow; email: OutgoingEmail };

/**
 * The send queue: the only place that sends an email, and only for a draft whose current revision the owner
 * approved. A send is never repeated by itself.
 */
export class Sender {
  /** Why a later email of this conversation must wait (a reply may not have been read yet), or null. */
  mustWait: (draft: DraftRow) => string | null = () => null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;
  private stopping = false;
  private lastCheck = -Infinity;
  /** Emails whose unknown outcome the owner is settling right now. */
  private settling = new Set<string>();
  /** The last look-up or "send again" of each email: the next one waits for it. */
  private lookUps = new Map<string, Promise<unknown>>();

  constructor(
    private ctx: OutreachContext,
    private accounts: MailAccounts,
    private leads: Leads,
    private drafts: Drafts,
  ) {}

  /** Call once at start-up: an email that was being sent when the app closed may have left. */
  start() {
    this.stopping = false;
    this.recover();
    this.drafts.holdIfInactive();
    this.timer = setInterval(() => this.kick(), SEND_EVERY_MS);
    this.timer.unref?.();
    this.kick();
  }

  recover() {
    const n = this.ctx.db
      .prepare("UPDATE email_drafts SET status = 'unknown', unsure_message_id = message_id, error = ?, updated_at = ? WHERE status = 'sending'")
      .run(`GrowMos closed while sending. ${UNSURE}`, this.iso()).changes;
    if (n) this.ctx.changed();
  }

  /** Runs a round now, if the queue was started. */
  kick() {
    if (!this.timer) return;
    this.tick().catch((err) => console.error("[outreach] send round failed", err));
  }

  isBusy(): boolean {
    return this.running !== null;
  }

  /** Stops the timer and waits for the email being sent. No new one is started. */
  async stop(waitMs = QUIT_WAIT_MS): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!this.running) return;
    let waited: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.running.catch(() => {}), new Promise((r) => (waited = setTimeout(r, waitMs)))]);
    clearTimeout(waited);
  }

  /** One round: looks for unknown ones, then sends approved emails that are due. Calls share the running round. */
  tick(): Promise<void> {
    this.running ??= this.round().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async round() {
    await null; // so `running` is set before anything can finish
    const nowMs = this.ctx.elapsed();
    if (nowMs - this.lastCheck >= CHECK_UNKNOWN_EVERY_MS) {
      this.lastCheck = nowMs;
      const unknown = this.ctx.db.prepare("SELECT id FROM email_drafts WHERE status = 'unknown'").all() as { id: string }[];
      for (const u of unknown) {
        if (this.stopping) return;
        await this.oneAtATime(u.id, () => this.lookUp(u.id)).catch(() => {});
      }
    }
    const due = this.ctx.db
      .prepare("SELECT id FROM email_drafts WHERE status = 'approved' AND send_at <= ? ORDER BY send_at, approved_at, rowid")
      .all(this.iso()) as { id: string }[];
    let sent = 0;
    for (const d of due) {
      if (this.stopping || sent >= MAX_PER_RUN) return;
      const claimed = this.claim(d.id);
      if (!claimed) continue;
      sent++;
      await this.deliver(claimed);
    }
  }

  /** Why an approved email waits in the queue, in a sentence for the owner, or null. */
  waitReason(draft: DraftRow): string | null {
    const account = draft.account_id ? this.accounts.row(draft.account_id) : undefined;
    if (!account) return null;
    if (account.status !== "ok") return "The mailbox isn't connected.";
    if (this.accounts.sentToday(account.id) >= account.daily_limit) return "Today's limit is reached.";
    // A meeting that was just approved overtakes a follow-up or an answer.
    if (draft.kind !== "meeting" && meetingUnderWay(this.ctx.db, draft.lead_id)) return "Waiting for the meeting to be booked.";
    // The notice to the owner is no email to the lead: nothing they wrote can make it wrong.
    return draft.kind === "first" || draft.to_owner ? null : this.mustWait(draft);
  }

  /**
   * Re-checks everything and flips approved -> sending in one transaction, with the Message-ID stored before
   * anything leaves.
   */
  private claim(id: string): Claimed | null {
    let out: Claimed | null = null;
    let changed = false;
    tx(this.ctx.db, () => {
      const draft = this.drafts.row(id);
      if (!draft || draft.status !== "approved" || draft.approved_revision !== draft.revision) return;
      const at = this.iso();
      // It may have been rescheduled since this round started.
      if (draft.send_at > at) return;
      const set = (sql: string, ...args: (string | null)[]) => {
        changed = true;
        this.ctx.db.prepare(`UPDATE email_drafts SET ${sql}, updated_at = ? WHERE id = ? AND status = 'approved'`).run(...args, at, id);
      };
      const askAgain = (why: string) => set("status = 'pending', revision = revision + 1, approved_revision = NULL, message_id = NULL, error = ?", why);

      if (!outreachActive(this.ctx.db)) return set("status = 'pending', approved_revision = NULL");
      const lead = this.leads.require(draft.lead_id);
      // Do-not-contact and the lead's state are about emails to the lead, not the owner's own notice.
      const problem = draft.to_owner ? null : leadProblem(this.ctx.db, lead, draft.kind);
      if (problem) return set("status = 'cancelled', error = ?", problem);
      if (!draft.to_owner && lead.email !== draft.to_email) return askAgain("The address changed. Check it before sending.");
      const account = draft.account_id ? this.accounts.row(draft.account_id) : undefined;
      if (!account) return askAgain("The mail account you approved it for was removed.");
      // A notice only ever goes to the mailbox that sends it.
      if (draft.to_owner && account.email !== draft.to_email) return askAgain("The address changed. Check it before sending.");
      if (draft.meeting_change_id) {
        const stale = meetingEmailProblem(this.ctx.db, draft, this.ctx.now(), "approve");
        if (stale) return askAgain(`${stale} Check it before sending.`);
        // Approved while the meeting was ahead, and it has started since. One approved after that goes out.
        const { start_at } = this.ctx.db.prepare("SELECT start_at FROM meeting_changes WHERE id = ?").get(draft.meeting_change_id) as { start_at: string };
        if (start_at <= at && (draft.approved_at ?? "") < start_at) return askAgain("The meeting time has passed. Check it before sending.");
      }
      // These wait in the queue and go out later.
      if (account.status !== "ok" && draft.error !== "The mail account isn't connected.") set("error = ?", "The mail account isn't connected.");
      if (this.waitReason(draft)) return;

      const files = JSON.parse(draft.attachments) as string[];
      let stamp: string | null = null;
      try {
        stamp = attachmentStamp(this.ctx.filesFolder, files);
      } catch {
        /* a missing file */
      }
      if (stamp !== draft.attachment_stamp) return askAgain("An attached file changed or is missing. Check it before sending.");

      const messageId = draft.message_id ?? `<${randomUUID()}@${account.email.split("@")[1]}>`;
      const references = (
        this.ctx.db
          .prepare("SELECT message_id FROM lead_messages WHERE lead_id = ? AND message_id IS NOT NULL ORDER BY created_at, rowid")
          .all(lead.id) as { message_id: string }[]
      ).map((r) => r.message_id);
      const won = this.ctx.db
        .prepare(
          `UPDATE email_drafts SET status = 'sending', message_id = ?, attempted_at = ?, error = NULL, updated_at = ?
           WHERE id = ? AND status = 'approved' AND revision = ?`,
        )
        .run(messageId, at, at, id, draft.revision).changes;
      if (won !== 1) return;
      changed = true;
      if (draft.kind === "first") {
        this.ctx.db
          .prepare("UPDATE leads SET status = 'sending', account_id = ?, updated_at = ? WHERE id = ? AND status IN ('scheduled', 'failed')")
          .run(account.id, at, lead.id);
      }
      out = {
        draft: { ...draft, message_id: messageId, attempted_at: at },
        account,
        email: {
          to: draft.to_email,
          toName: draft.to_name || null,
          fromName: account.sender_name,
          subject: draft.subject,
          body: draft.body,
          attachments: files.map((name) => ({ filename: name.split(/[\\/]/).pop()!, path: attachmentPath(this.ctx.filesFolder, name) })),
          messageId,
          replyTo:
            draft.kind !== "first" && !draft.to_owner && lead.last_message_id
              ? // A conversation id of another mailbox means nothing to this one.
                { threadKey: this.threadOf(lead, account.id), messageId: lead.last_message_id, references }
              : null,
        },
      };
    });
    if (changed) this.ctx.changed();
    return out;
  }

  private threadOf(lead: LeadRow, accountId: string): string | null {
    const last = this.ctx.db
      .prepare(
        "SELECT thread_key FROM lead_messages WHERE lead_id = ? AND account_id = ? AND thread_key IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get(lead.id, accountId) as { thread_key: string } | undefined;
    return last?.thread_key ?? (lead.account_id === accountId ? lead.thread_key : null);
  }

  private async deliver({ draft, account, email }: Claimed) {
    let provider: MailProvider;
    try {
      provider = this.accounts.provider(account);
    } catch (err) {
      return this.fail(draft, err instanceof UserError ? err.message : "The mailbox couldn't be opened.");
    }
    // An earlier try may have left after all: look before sending it again.
    if (draft.unsure_message_id) {
      let found: SentEmail | null;
      try {
        found = await provider.findByMessageId(draft.unsure_message_id);
      } catch (err) {
        if (err instanceof LoginError && this.accounts.isCurrent(account.id, provider)) this.accounts.loginFailed(account.id, err.message);
        return this.fail(draft, "The mailbox couldn't be checked. Try again later.");
      }
      if (found) return this.recordSent(draft.id, (d) => d.status === "sending", { ...found, messageId: draft.unsure_message_id });
      // A reply may have proved meanwhile that the first try left.
      if (this.drafts.row(draft.id)?.status !== "sending") return;
    }
    try {
      const sent = await provider.send(email);
      this.recordSent(draft.id, (d) => d.status === "sending", sent);
    } catch (err) {
      if (err instanceof SendError && err.outcome === "not_sent") this.fail(draft, err.message);
      else this.unsure(draft, err);
      if (err instanceof SendError && err.login && this.accounts.isCurrent(account.id, provider)) this.accounts.loginFailed(account.id, err.message);
    }
  }

  private fail(draft: DraftRow, why: string) {
    const at = this.iso();
    tx(this.ctx.db, () => {
      this.ctx.db.prepare("UPDATE email_drafts SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND status = 'sending'").run(why, at, draft.id);
      // The owner's own notice says nothing about the lead.
      if (draft.to_owner) return;
      this.ctx.db
        .prepare("UPDATE leads SET status = CASE WHEN status = 'sending' THEN 'failed' ELSE status END, error = ?, updated_at = ? WHERE id = ?")
        .run(why, at, draft.lead_id);
    });
    this.ctx.changed();
  }

  private unsure(draft: DraftRow, err: unknown) {
    console.error("[outreach] send outcome unknown", err instanceof Error ? err.name : "");
    const why = err instanceof SendError ? `${err.message} ${UNSURE}` : UNSURE;
    this.ctx.db
      .prepare("UPDATE email_drafts SET status = 'unknown', unsure_message_id = message_id, error = ?, updated_at = ? WHERE id = ? AND status = 'sending'")
      .run(why, this.iso(), draft.id);
    this.ctx.changed();
  }

  /** Stores what left the mailbox. `expected` and the "already sent" check make sure it is recorded once. */
  private recordSent(id: string, expected: (draft: DraftRow) => boolean, sent: SentEmail | null) {
    tx(this.ctx.db, () => {
      const draft = this.drafts.row(id);
      if (!draft || draft.status === "sent" || !expected(draft)) return;
      // The notice is no part of the conversation with the lead.
      if (draft.to_owner) {
        const now = this.iso();
        this.ctx.db
          .prepare("UPDATE email_drafts SET status = 'sent', sent_at = ?, error = NULL, updated_at = ? WHERE id = ?")
          .run(draft.attempted_at ?? now, now, id);
        return;
      }
      const lead = this.leads.require(draft.lead_id);
      const at = this.iso();
      const when = draft.attempted_at ?? at;
      const messageId = sent?.messageId || draft.message_id;
      this.ctx.db.prepare("UPDATE email_drafts SET status = 'sent', sent_at = ?, error = NULL, updated_at = ? WHERE id = ?").run(when, at, id);
      this.ctx.db
        .prepare(
          `INSERT INTO lead_messages (id, lead_id, account_id, thread_key, draft_id, direction, kind, provider_message_id, message_id, subject, body,
             created_at) VALUES (?, ?, ?, ?, ?, 'out', ?, ?, ?, ?, ?, ?)`,
        )
        .run(randomUUID(), lead.id, draft.account_id, sent?.threadKey ?? null, id, draft.kind, sent?.id ?? null, messageId, draft.subject, draft.body, when);
      this.ctx.db
        .prepare(
          `UPDATE leads SET status = CASE WHEN ? = 'first' AND status IN ('scheduled', 'sending', 'failed') THEN 'sent' ELSE status END,
             account_id = coalesce(account_id, ?), thread_key = CASE WHEN account_id IS NULL THEN ? ELSE coalesce(thread_key, ?) END,
             -- A message of theirs that came after it stays the one to answer.
             last_message_id = CASE WHEN EXISTS (SELECT 1 FROM lead_messages i WHERE i.lead_id = leads.id AND i.direction = 'in'
               AND coalesce(i.intent, '') NOT IN ('auto_reply', 'bounce') AND i.created_at >= ?) THEN last_message_id ELSE ? END,
             subject = coalesce(subject, ?),
             followups_sent = followups_sent + ?, last_outbound_at = ?, error = NULL, updated_at = ? WHERE id = ?`,
        )
        .run(draft.kind, draft.account_id, sent?.threadKey ?? null, sent?.threadKey ?? null, when, messageId, draft.subject, draft.kind === "followup" ? 1 : 0, when, at, lead.id);
    });
    this.ctx.changed();
  }

  /**
   * Look-ups and "send again" of one email never overlap, so no old look-up is still running when a new send is
   * approved: a late find could no longer stop it.
   */
  private oneAtATime<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.lookUps.get(id) ?? Promise.resolve()).then(fn);
    const settled = run.catch(() => {});
    this.lookUps.set(id, settled);
    void settled.then(() => {
      if (this.lookUps.get(id) === settled) this.lookUps.delete(id);
    });
    return run;
  }

  /** A reply quotes the Message-ID of an email not recorded as sent: it did leave, and is not sent again. */
  confirmSent(id: string, messageId: string) {
    this.recordSent(id, () => true, { id: messageId, threadKey: null, messageId });
  }

  /** Looks in the mailbox for an unknown email. True when it was found (and is now recorded as sent). */
  private async lookUp(id: string): Promise<boolean> {
    const draft = this.drafts.row(id);
    if (!draft || draft.status !== "unknown" || !draft.message_id) return false;
    const account = draft.account_id ? this.accounts.row(draft.account_id) : undefined;
    if (!account) throw new UserError("The mail account it was sent from was removed.");
    let found: SentEmail | null;
    try {
      found = await this.accounts.provider(account).findByMessageId(draft.message_id);
    } catch (err) {
      console.error("[outreach] looking up an email failed", err instanceof Error ? err.name : "");
      throw new UserError("The mailbox couldn't be checked. Try again later.");
    }
    // By Message-ID: the owner may have settled it as "sent" while the mailbox was being read.
    if (found) this.recordSent(id, (d) => d.message_id === draft.message_id, found);
    return Boolean(found);
  }

  async checkUnknown(id: string): Promise<EmailDraft> {
    this.requireUnknown(id);
    await this.oneAtATime(id, () => this.lookUp(id));
    return this.drafts.get(id)!;
  }

  /** The owner decides about an unknown email, one decision at a time. */
  async settleUnknown(id: string, choice: "sent" | "send_again", revision: number): Promise<EmailDraft> {
    this.requireUnknown(id, revision);
    if (this.settling.has(id)) throw new UserError("This email is already being checked. Wait a moment.");
    if (choice !== "sent" && choice !== "send_again") throw new UserError("Choose whether it was sent or should be sent again.");
    this.settling.add(id);
    try {
      if (choice === "sent") this.recordSent(id, (d) => d.status === "unknown", null);
      else await this.oneAtATime(id, () => this.sendAgain(id, revision));
    } finally {
      this.settling.delete(id);
    }
    return this.drafts.get(id)!;
  }

  /** Looks in the mailbox once more; only when it isn't there does it go back in the queue, as a new revision. */
  private async sendAgain(id: string, revision: number) {
    // Found now, or by a look-up that was already running.
    if ((await this.lookUp(id)) || this.drafts.row(id)?.status === "sent") return;
    tx(this.ctx.db, () => {
      // Checked again: the mailbox look-up took time.
      const draft = this.requireUnknown(id, revision);
      if (!outreachActive(this.ctx.db)) throw new UserError("Turn on the Outreach plugin first.");
      const stale = meetingEmailProblem(this.ctx.db, draft, this.ctx.now(), "again");
      if (stale) throw new UserError(`${stale} Mark it as sent, or leave it.`);
      if (!draft.to_owner) {
        if (this.leads.answered(draft.lead_id, draft.attempted_at ?? "")) {
          throw new UserError("They already answered, so it most likely arrived. Mark it as sent.");
        }
        const problem = leadProblem(this.ctx.db, this.leads.require(draft.lead_id), draft.kind);
        if (problem) throw new UserError(problem);
      }
      const at = this.iso();
      // The Message-ID stays, so the first try can still be found.
      this.ctx.db
        .prepare(
          `UPDATE email_drafts SET status = 'approved', revision = revision + 1, approved_revision = revision + 1, approved_at = ?,
             error = NULL, updated_at = ? WHERE id = ? AND status = 'unknown'`,
        )
        .run(at, at, id);
    });
    this.ctx.changed();
    this.kick();
  }

  private requireUnknown(id: string, revision?: number): DraftRow {
    const draft = this.drafts.row(id);
    if (!draft || draft.status !== "unknown") throw new UserError("This email isn't in doubt any more.");
    if (revision !== undefined && draft.revision !== revision) throw new UserError("This email changed since you saw it. Check it again.");
    return draft;
  }

  private iso() {
    return this.ctx.now().toISOString();
  }
}
