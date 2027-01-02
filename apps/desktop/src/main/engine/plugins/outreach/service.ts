import type { LeadDetail, LeadStatus, OutreachNumbers } from "@growmos/shared";
import type { AgentStore } from "../../agents";
import type { AiService } from "../../ai";
import type { Db } from "../../db";
import type { KnowledgeStore } from "../../knowledge";
import type { SecretStore } from "../../secrets";
import type { CalendarFactory } from "./calendar/types";
import { MailAccounts, type MailProviderFactory, type SignIns } from "./accounts";
import { localMidnight, outreachActive, type OutreachContext } from "./common";
import { Dashboard } from "./dashboard";
import { Drafts } from "./drafts";
import { Finder, type FinderOptions } from "./finder/finder";
import { realTransport } from "../../web/transport";
import { LeadImport } from "./import";
import { Inbox } from "./inbox";
import { Leads } from "./leads";
import { Meetings } from "./meetings";
import { Sender } from "./sender";
import { Templates } from "./templates";
import { Writer } from "./writer";

export const STATUS_WORDS: Record<LeadStatus, string> = {
  scheduled: "not emailed yet",
  sending: "sending",
  sent: "waiting for a reply",
  replied: "replied",
  meeting_booked: "meeting booked",
  not_interested: "not interested",
  failed: "failed",
  stopped: "stopped",
};

/** Email outreach: accounts, leads, emails, the send queue and the numbers. */
export class OutreachService {
  /** Called after anything changes; the IPC layer tells the window. */
  onChanged: () => void = () => {};
  readonly accounts: MailAccounts;
  readonly leads: Leads;
  readonly drafts: Drafts;
  readonly sender: Sender;
  readonly imports: LeadImport;
  readonly inbox: Inbox;
  readonly writer: Writer;
  readonly meetings: Meetings;
  readonly finder: Finder;
  readonly templates: Templates;
  readonly dashboard: Dashboard;
  private ctx: OutreachContext;

  constructor(opts: {
    db: Db;
    agents: AgentStore;
    store: KnowledgeStore;
    ai: AiService;
    secrets: SecretStore;
    filesFolder: string;
    mail: MailProviderFactory;
    signIns?: SignIns;
    calendar?: CalendarFactory;
    /** How the lead finder reaches the web; test runs give a fake one. */
    finder?: FinderOptions;
    now?: () => Date;
    elapsed?: () => number;
  }) {
    this.ctx = {
      db: opts.db,
      now: opts.now ?? (() => new Date()),
      elapsed: opts.elapsed ?? (() => performance.now()),
      filesFolder: opts.filesFolder,
      changed: () => this.changed(),
    };
    this.accounts = new MailAccounts(this.ctx, opts.mail, opts.secrets, opts.signIns);
    this.leads = new Leads(this.ctx, this.accounts);
    this.drafts = new Drafts(this.ctx, this.accounts, this.leads);
    this.templates = new Templates(this.ctx);
    this.sender = new Sender(this.ctx, this.accounts, this.leads, this.drafts);
    this.imports = new LeadImport(this.ctx, this.accounts, this.leads, this.drafts);
    this.finder = new Finder(this.ctx, { ai: opts.ai, agents: opts.agents }, this.leads, this.accounts, opts.finder ?? { web: realTransport });
    this.inbox = new Inbox(this.ctx, this.accounts, this.leads);
    this.writer = new Writer(this.ctx, { ai: opts.ai, agents: opts.agents, store: opts.store }, this.accounts, this.leads, this.drafts);
    this.dashboard = new Dashboard(this.ctx, this.accounts, this.writer);
    this.meetings = new Meetings(this.ctx, this.accounts, this.leads, this.drafts, opts.calendar);
    this.meetings.onQueued = () => this.sender.kick();
    this.meetings.checkEmail = (id) => this.sender.checkUnknown(id);
    this.meetings.retryEmail = (id, revision, accountId) => void this.drafts.retry(id, revision, accountId);
    this.writer.meetingRequest = (leadId, preferred, messageId, accountId) => this.meetings.forReply(leadId, preferred, messageId, accountId);
    this.drafts.onQueued = () => this.sender.kick();
    this.leads.onNeedsEmail = () => this.writer.kick();
    this.leads.writingId = () => this.writer.current;
    this.accounts.onConnected = (id) => {
      this.inbox.connected(id);
      this.writer.resume();
    };
    this.inbox.onRound = () => {
      this.writer.kick();
      this.sender.kick();
    };
    this.inbox.onProof = (draftId, messageId) => this.sender.confirmSent(draftId, messageId);
    this.writer.inboxFresh = (accountId) => this.inbox.isFresh(accountId);
    // A later email never goes out while a reply of this lead may be unread, in any mailbox they were emailed from.
    this.sender.mustWait = (draft) => {
      for (const id of new Set([draft.account_id!, ...this.leads.emailedFrom(draft.lead_id)])) {
        const account = this.accounts.row(id);
        // A removed mailbox can't be read: no follow-up then, but an answer to what they wrote elsewhere may go.
        if (!account && draft.kind !== "followup") continue;
        if (account?.status !== "ok") return "The mailbox isn't connected.";
        if (!this.inbox.isFresh(id)) return "Waiting until your inbox is read.";
      }
      return opts.db.prepare("SELECT 1 FROM incoming_retry WHERE lead_id = ?").get(draft.lead_id) ? "Waiting until your inbox is read." : null;
    };
    this.drafts.holdReason = (draft) => this.sender.waitReason(draft);
    // Archiving the agent or disabling the plugin stops all outreach work at once.
    opts.agents.onArchive(() => {
      this.drafts.holdIfInactive();
      if (outreachActive(opts.db)) return;
      this.writer.abort();
      this.finder.halt();
      this.inbox.cancel();
      this.accounts.cancelSignIn();
      this.accounts.closeAll();
    });
  }

  get db(): Db {
    return this.ctx.db;
  }

  get filesFolder(): string {
    return this.ctx.filesFolder;
  }

  /** Starts every timer: the inbox first, so nothing is followed up before the replies are read. */
  start() {
    this.accounts.checkSecrets();
    this.inbox.start();
    this.meetings.start();
    this.sender.start();
    this.writer.start();
    this.finder.recover();
  }

  /** Stops the timers and ends the AI call (nothing of it is saved), waits for an email on its way, then closes the mailboxes. */
  async stop(): Promise<void> {
    this.inbox.stop();
    this.meetings.stop();
    this.accounts.cancelSignIn();
    this.writer.stop();
    this.finder.shutdown();
    await this.sender.stop();
    this.accounts.closeAll();
  }

  /** Reads the inboxes now. */
  checkNow(): Promise<void> {
    return this.inbox.tick();
  }

  changed() {
    try {
      this.onChanged();
    } catch (err) {
      console.error("[outreach] listener failed", err);
    }
  }

  lead(id: string): LeadDetail | null {
    const lead = this.leads.get(id);
    return lead ? { ...lead, messages: this.leads.messages(id), drafts: this.drafts.list({ leadId: id }) } : null;
  }

  numbers(): OutreachNumbers {
    const db = this.ctx.db;
    const n = (sql: string, ...args: string[]) => (db.prepare(sql).get(...args) as { n: number }).n;
    const byStatus = Object.fromEntries(
      (db.prepare("SELECT status, count(*) AS n FROM leads GROUP BY status").all() as { status: LeadStatus; n: number }[]).map((r) => [r.status, r.n]),
    );
    const now = this.ctx.now();
    const week = new Date(now.getTime() - 7 * 86_400_000).toISOString();
    const sent = "SELECT count(*) AS n FROM lead_messages WHERE direction = 'out' AND created_at >= ?";
    const drafts = (status: string) => n("SELECT count(*) AS n FROM email_drafts WHERE status = ?", status);
    return {
      active: outreachActive(db),
      leads: n("SELECT count(*) AS n FROM leads"),
      byStatus,
      waitingDrafts: drafts("pending"),
      queued: drafts("approved"),
      failed: drafts("failed"),
      meetingsWaiting: n(
        `SELECT count(*) AS n FROM meeting_changes WHERE status = 'proposed'
           OR (status = 'approved' AND lead_draft_id IS NULL AND cal_state IN ('failed', 'unknown'))`,
      ),
      meetingsComing: n("SELECT count(*) AS n FROM meetings WHERE status = 'booked' AND end_at > ?", now.toISOString()),
      unknown: drafts("unknown"),
      waitingCards: n("SELECT count(*) AS n FROM action_cards WHERE status = 'proposed'"),
      sentToday: n(sent, localMidnight(now).toISOString()),
      sentLast7Days: n(sent, week),
      paused: this.writer.pausedMessage,
      newSearches: this.finder.unseen(),
      repliesLast7Days: n(
        "SELECT count(*) AS n FROM lead_messages WHERE direction = 'in' AND coalesce(intent, '') NOT IN ('auto_reply', 'bounce') AND created_at >= ?",
        week,
      ),
    };
  }

  /** What of outreach the owner can act on now; nothing while its agent is off. */
  waiting(): number {
    const active = "EXISTS (SELECT 1 FROM plugin_agents p JOIN agents a ON a.id = p.agent_id WHERE p.plugin_id = 'outreach' AND a.status = 'active')";
    const n = (sql: string) => (this.ctx.db.prepare(sql).get() as { n: number }).n;
    // Failed and maybe-sent emails need the owner too.
    const drafts = n(`SELECT count(*) AS n FROM email_drafts WHERE status IN ('pending', 'failed', 'unknown') AND ${active}`);
    // A booking's own emails are counted as emails: here only proposals and a failed or unclear calendar part.
    const meetings = n(
      `SELECT count(*) AS n FROM meeting_changes WHERE (status = 'proposed'
         OR (status = 'approved' AND lead_draft_id IS NULL AND cal_state IN ('failed', 'unknown'))) AND ${active}`,
    );
    return drafts + meetings;
  }

  /** A few lines for the master agent's team record ("" while outreach is not used). */
  teamRecord(): string {
    const x = this.numbers();
    if (!x.leads && !x.waitingCards) return "";
    const meetings = x.meetingsComing || x.meetingsWaiting ? `Meetings coming: ${x.meetingsComing}. Meetings waiting for the owner: ${x.meetingsWaiting}.` : "";
    const statuses = Object.entries(x.byStatus)
      .map(([s, count]) => `${count} ${STATUS_WORDS[s as LeadStatus]}`)
      .join(", ");
    return [
      `Outreach is ${x.active ? "on" : "off (nothing is sent)"}. Counted now.`,
      `Leads: ${x.leads}${statuses ? ` (${statuses})` : ""}.`,
      `Emails waiting for the owner's approval: ${x.waitingDrafts}. Proposals waiting: ${x.waitingCards}. Approved, not sent yet: ${x.queued}.`,
      `Sent today: ${x.sentToday}. Sent in 7 days: ${x.sentLast7Days}. Replies in 7 days: ${x.repliesLast7Days}.`,
      meetings,
      x.paused ? `No emails are being written: ${x.paused}` : "",
      x.failed || x.unknown ? `Needs the owner: ${x.failed} failed, ${x.unknown} with unknown outcome.` : "",
    ]
      .filter(Boolean)
      .join("\n");
  }
}
