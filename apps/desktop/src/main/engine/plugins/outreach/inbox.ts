import { tx } from "../../db";
import { UserError } from "../../knowledge";
import { LoginError, MESSAGE_GONE } from "./mail/errors";
import type { IncomingRef, MailProvider } from "./mail/types";
import type { AccountRow, MailAccounts } from "./accounts";
import { cleanEmail, outreachActive, type OutreachContext } from "./common";
import type { Leads } from "./leads";

const EVERY_MS = 2 * 60_000;
const LOOK_BACK_DAYS = 14;
const MAX_LOOK_BACK_DAYS = 90;
const DAY_MS = 86_400_000;
/** A later email goes out only when the inbox was read this recently. */
const FRESH_MS = 5 * 60_000;
const MAX_PAUSE_MS = 30 * 60_000;

type Waiting = { id: string; lead_id: string; created_at: string };

/** What was sent from one mailbox, looked up once per round. */
type Sent = {
  threads: Map<string, string>;
  messageIds: Map<string, string>;
  /** Emails not recorded as sent, by the Message-ID they were tried with. */
  open: Map<string, { draftId: string; leadId: string }>;
  /** Received emails that are stored already. */
  known: Set<string>;
};

/**
 * Reads the replies of leads. An email is matched to a lead by its conversation or the Message-IDs it answers;
 * anything that doesn't match is the owner's private mail and is never downloaded, stored or logged.
 * No AI here: a reply is stored (and follow-ups stop) before anything is read by a model.
 */
export class Inbox {
  /** Called after a round, so writing and sending can go on. */
  onRound: () => void = () => {};
  /** An email not recorded as sent is answered by a lead: it did leave. */
  onProof: (draftId: string, messageId: string) => void = () => {};
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;
  /** Raised by stop and cancel: a round from before saves nothing more. */
  private generation = 0;
  private pauses = new Map<string, { failures: number; until: number }>();
  private readAt = new Map<string, number>();
  /** Emails already dealt with (the owner's own ones that sit in a lead's conversation). */
  private done = new Set<string>();
  /** Sent emails whose conversation id wasn't found, so they aren't looked up again and again. */
  private unfound = new Set<string>();
  private again = false;

  constructor(
    private ctx: OutreachContext,
    private accounts: MailAccounts,
    private leads: Leads,
  ) {}

  start() {
    this.timer = setInterval(() => this.kick(), EVERY_MS);
    this.timer.unref?.();
    this.kick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.cancel();
  }

  /** The round that is running saves nothing more (quit, outreach off). */
  cancel() {
    this.generation++;
    this.readAt.clear();
    this.running = null;
  }

  /** A mailbox was connected or works again: read it now. */
  connected(accountId: string) {
    this.pauses.delete(accountId);
    this.readAt.delete(accountId);
    if (!this.timer) return;
    this.again = true;
    this.kick();
  }

  private kick() {
    this.tick().catch((err) => console.error("[outreach] inbox round failed", err instanceof Error ? err.name : ""));
  }

  /** One round over all mailboxes. Calls share the running round. */
  tick(): Promise<void> {
    if (this.running) return this.running;
    const round: Promise<void> = this.round().finally(() => {
      if (this.running === round) this.running = null;
    });
    return (this.running = round);
  }

  /**
   * Whether it is safe to write or send a later email from this mailbox: its replies were read a moment ago
   * (or nothing was ever sent from it). Always true while the inbox was not started (tests of the queue alone).
   */
  isFresh(accountId: string): boolean {
    if (!this.timer || !this.hasSent(accountId)) return true;
    const at = this.readAt.get(accountId);
    return at !== undefined && this.ctx.elapsed() - at <= FRESH_MS;
  }

  private async round() {
    await null;
    const generation = this.generation;
    const stale = () => generation !== this.generation || !outreachActive(this.ctx.db);
    do {
      this.again = false;
      if (stale()) return;
      for (const account of this.accounts.rows()) {
        if (stale()) return;
        if (account.status !== "ok") continue;
        const pause = this.pauses.get(account.id);
        if (pause && this.ctx.elapsed() < pause.until) continue;
        let provider: MailProvider | undefined;
        try {
          if (this.hasSent(account.id)) provider = this.accounts.provider(account);
          await this.check(account, provider, stale);
          this.pauses.delete(account.id);
        } catch (err) {
          if (stale()) return;
          // What a replaced or removed provider says no longer counts.
          if (!provider || this.accounts.isCurrent(account.id, provider)) this.failed(account, err);
        }
      }
    } while (this.again);
    this.onRound();
  }

  private failed(account: AccountRow, err: unknown) {
    const why = err instanceof UserError ? err.message : "The mailbox couldn't be read.";
    if (err instanceof LoginError) {
      this.accounts.loginFailed(account.id, why);
      return;
    }
    console.error("[outreach] reading a mailbox failed", err instanceof Error ? err.name : "");
    // A network problem passes: try again, less and less often.
    const failures = (this.pauses.get(account.id)?.failures ?? 0) + 1;
    this.pauses.set(account.id, { failures, until: this.ctx.elapsed() + Math.min(EVERY_MS * 2 ** (failures - 1), MAX_PAUSE_MS) });
    this.ctx.db.prepare("UPDATE mail_accounts SET last_error = ? WHERE id = ?").run(why, account.id);
    this.ctx.changed();
  }

  /** `provider` is missing when nothing was sent from the mailbox: nothing can be a reply, so it isn't even opened. */
  private async check(account: AccountRow, provider: MailProvider | undefined, stale: () => boolean) {
    if (provider) {
      if (account.auth !== "password") await this.findConversations(account, provider, stale);
      if (stale()) return;
      const refs = await provider.listIncoming(this.lookBack(account));
      if (stale()) return;
      // Every known reply is noted before the first download, so follow-ups to these leads wait from now on.
      tx(this.ctx.db, () => this.note(account, refs));
      await this.download(account, provider, stale);
      if (stale()) return;
    }
    this.readAt.set(account.id, this.ctx.elapsed());
    this.ctx.db.prepare("UPDATE mail_accounts SET checked_at = ?, last_error = NULL WHERE id = ?").run(this.iso(), account.id);
    this.ctx.changed();
  }

  /**
   * Google and Microsoft answer by conversation. Emails recorded without one (sent by app password, or settled by
   * hand) are looked up in the mailbox first.
   */
  private async findConversations(account: AccountRow, provider: MailProvider, stale: () => boolean) {
    const rows = this.ctx.db
      .prepare(
        "SELECT id, message_id FROM lead_messages WHERE account_id = ? AND direction = 'out' AND thread_key IS NULL AND message_id IS NOT NULL",
      )
      .all(account.id) as { id: string; message_id: string }[];
    for (const row of rows) {
      if (this.unfound.has(row.id)) continue;
      const found = await provider.findByMessageId(row.message_id);
      if (stale()) return;
      if (found?.threadKey) this.ctx.db.prepare("UPDATE lead_messages SET thread_key = ? WHERE id = ?").run(found.threadKey, row.id);
      else this.unfound.add(row.id);
    }
  }

  /**
   * 14 days, or back to the last successful read when that is longer ago. A new or reconnected mailbox goes back to
   * the oldest conversation that is still open. At most 90 days.
   */
  private lookBack(account: AccountRow): number {
    let since = account.checked_at;
    if (!since) {
      const oldest = this.ctx.db
        .prepare(
          `SELECT min(m.created_at) AS at FROM lead_messages m JOIN leads l ON l.id = m.lead_id
           WHERE m.account_id = ? AND m.direction = 'out' AND l.status NOT IN ('stopped', 'not_interested') AND l.bounced_at IS NULL`,
        )
        .get(account.id) as { at: string | null };
      since = oldest.at;
    }
    if (!since) return LOOK_BACK_DAYS;
    // One day more, so nothing falls between two listings.
    const days = Math.ceil((this.ctx.now().getTime() - Date.parse(since)) / DAY_MS) + 1;
    return days > LOOK_BACK_DAYS ? Math.min(days, MAX_LOOK_BACK_DAYS) : LOOK_BACK_DAYS;
  }

  private hasSent(accountId: string): boolean {
    return Boolean(
      this.ctx.db
        .prepare(
          `SELECT 1 FROM lead_messages WHERE account_id = ? AND direction = 'out'
           UNION ALL SELECT 1 FROM email_drafts WHERE account_id = ? AND to_owner = 0 AND (status IN ('sending', 'unknown') OR unsure_message_id IS NOT NULL) LIMIT 1`,
        )
        .get(accountId, accountId),
    );
  }

  private sentFrom(accountId: string): Sent {
    const all = <T>(sql: string) => this.ctx.db.prepare(sql).all(accountId) as T[];
    const sent: Sent = { threads: new Map(), messageIds: new Map(), open: new Map(), known: new Set() };
    // Oldest first: the newest lead of a conversation wins.
    for (const r of all<{ lead_id: string; thread_key: string | null; message_id: string | null }>(
      "SELECT lead_id, thread_key, message_id FROM lead_messages WHERE account_id = ? AND direction = 'out' ORDER BY created_at, rowid",
    )) {
      if (r.thread_key) sent.threads.set(r.thread_key, r.lead_id);
      if (r.message_id) sent.messageIds.set(r.message_id, r.lead_id);
    }
    for (const r of all<{ id: string; lead_id: string; message_id: string | null; unsure_message_id: string | null }>(
      `SELECT id, lead_id, message_id, unsure_message_id FROM email_drafts
       WHERE account_id = ? AND to_owner = 0 AND status != 'sent' AND (message_id IS NOT NULL OR unsure_message_id IS NOT NULL)`,
    )) {
      for (const messageId of [r.message_id, r.unsure_message_id]) {
        if (messageId) sent.open.set(messageId, { draftId: r.id, leadId: r.lead_id });
      }
    }
    for (const r of all<{ id: string }>(
      "SELECT provider_message_id AS id FROM lead_messages WHERE account_id = ? AND direction = 'in' AND provider_message_id IS NOT NULL",
    )) {
      sent.known.add(r.id);
    }
    return sent;
  }

  /** Lists the matched emails as waiting to be downloaded. */
  private note(account: AccountRow, refs: IncomingRef[]) {
    const sent = this.sentFrom(account.id);
    const insert = this.ctx.db.prepare(
      "INSERT OR IGNORE INTO incoming_retry (account_id, provider_message_id, lead_id, created_at) VALUES (?, ?, ?, ?)",
    );
    const at = this.iso();
    for (const ref of refs) {
      if (sent.known.has(ref.id) || this.done.has(`${account.id}:${ref.id}`)) continue;
      const leadId = this.match(sent, ref);
      if (leadId) insert.run(account.id, ref.id, leadId, at);
    }
  }

  /** The lead whose conversation the email belongs to, else whose email it answers. */
  private match(sent: Sent, ref: IncomingRef): string | null {
    const thread = ref.threadKey ? sent.threads.get(ref.threadKey) : undefined;
    if (thread) return thread;
    // Newest first: the email it answers directly comes last in the list.
    for (let i = ref.replyToIds.length - 1; i >= 0; i--) {
      const messageId = ref.replyToIds[i]!;
      const open = sent.open.get(messageId);
      if (open) {
        sent.open.delete(messageId);
        sent.messageIds.set(messageId, open.leadId);
        this.onProof(open.draftId, messageId);
        return open.leadId;
      }
      const lead = sent.messageIds.get(messageId);
      if (lead) return lead;
    }
    return null;
  }

  /** Downloads what is listed, also what failed before. One that fails stays listed for the next round. */
  private async download(account: AccountRow, provider: MailProvider, stale: () => boolean) {
    const waiting = this.ctx.db
      .prepare("SELECT provider_message_id AS id, lead_id, created_at FROM incoming_retry WHERE account_id = ? ORDER BY created_at, rowid")
      .all(account.id) as Waiting[];
    const forget = (id: string) =>
      this.ctx.db.prepare("DELETE FROM incoming_retry WHERE account_id = ? AND provider_message_id = ?").run(account.id, id);
    // Oldest first, so several new emails end up in the order they were written.
    const mails = [];
    for (const item of waiting) {
      try {
        const mail = await provider.getMessage(item.id);
        mails.push({ ...item, mail });
      } catch (err) {
        if (err instanceof LoginError) throw err;
        if (stale()) return;
        // It was a reply to this lead, and the owner can still find it: it counts, without its text.
        if (err instanceof UserError && err.message === MESSAGE_GONE) {
          tx(this.ctx.db, () => {
            this.leads.recordIncoming(item.lead_id, {
              providerMessageId: item.id,
              messageId: "",
              subject: "",
              body: "",
              fromEmail: "",
              receivedAt: item.created_at,
              accountId: account.id,
            });
            forget(item.id);
          });
        } else console.error("[outreach] downloading a reply failed", err instanceof Error ? err.name : "");
      }
      if (stale()) return;
    }
    mails.sort((a, b) => a.mail.receivedAt.localeCompare(b.mail.receivedAt));
    const own = new Set(this.accounts.rows().map((r) => r.email));
    for (const { id, lead_id, mail } of mails) {
      tx(this.ctx.db, () => {
        // The owner's own emails in a conversation (from any of their mailboxes) are no reply.
        if (!own.has(cleanEmail(mail.fromEmail))) {
          this.leads.recordIncoming(lead_id, {
            providerMessageId: id,
            messageId: mail.messageId,
            subject: mail.subject,
            body: mail.body,
            receivedAt: mail.receivedAt,
            threadKey: mail.threadKey,
            fromEmail: mail.fromEmail,
            accountId: account.id,
          });
        }
        forget(id);
      });
      this.done.add(`${account.id}:${id}`);
    }
  }

  private iso() {
    return this.ctx.now().toISOString();
  }
}
