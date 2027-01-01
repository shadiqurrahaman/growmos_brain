import { generateText, Output } from "ai";
import type { z } from "zod";
import type { ComposeHelp, ComposeHelpInput, EmailDraft, Lead, OutreachSettings } from "@growmos/shared";
import type { AgentStore } from "../../agents";
import { providerOf, toStructuredError, toUserError, type AiService, needsOwner, statusOf } from "../../ai";
import { tx } from "../../db";
import { UserError, type KnowledgeStore } from "../../knowledge";
import { buildSystemPrompt, NO_OWNER, NO_SETUP, stripFences, type OwnerContext, type PromptKnowledge, type SetupContext } from "../../prompt";
import type { AccountRow, MailAccounts } from "./accounts";
import { isBlocked, LIMITS, meetingUnderWay, outreachActive, parseWhen, text, type OutreachContext } from "./common";
import { leadProblem, type DraftRow, type Drafts } from "./drafts";
import {
  bodyOnly,
  classification,
  classifyRules,
  composed,
  composeRules,
  EMAIL_LIMITS,
  hasPlaceholder,
  subjectAndBody,
  writerRules,
  type EmailKind,
  type WriteMode,
} from "./emailPrompts";
import { MAX_FOLLOWUPS, type LeadRow, type Leads } from "./leads";
import type { ReplyPlan } from "./meetings";

const EVERY_MS = 60_000;
const FOLLOWUPS_EVERY_MS = 15 * 60_000;
const WRITE_AHEAD_MS = 24 * 60 * 60_000;
export const MAX_WAITING_FIRST = 30;
const HISTORY_MESSAGES = 10;
const HISTORY_CHARS = 2_000;
const CHAT_MESSAGES = 12;
const KNOWLEDGE_HITS = 5;
const AI_TIMEOUT_MS = 120_000;
/** Pauses after the first and second failed try; the third one is the last. */
const RETRY_AFTER_MS = [60_000, 5 * 60_000];
const AI_PAUSE_MS = 10 * 60_000;
const MAX_AI_PAUSE_MS = 60 * 60_000;
const FAILURES_BEFORE_PAUSE = 3;
const KEEPS_FAILING = "Writing keeps failing. It will be tried again later.";
const DAY_MS = 86_400_000;
const WROTE_AGAIN = "They wrote again: check it before sending.";
const OFF = "Turn on the Outreach plugin first.";
const UNREADABLE = "This model couldn't write the email. Choose another model.";

/** No key, a bad key or no credit: every email would fail the same way, so all writing pauses. */
class AiUnavailable extends UserError {}
/** "Not allowed": for this one email, unless another lead gets it too. */
class Forbidden extends UserError {}
/** Trying again won't help. */
class GiveUp extends UserError {}

type JobKind = "classify" | "answer" | "asked" | "first" | "followup";
type Job = { kind: JobKind; leadId: string; messageId?: string };

type Written = { subject: string; body: string; sources: string[]; tokensIn: number; tokensOut: number };

type MessageRow = { id: string; direction: "in" | "out"; subject: string; body: string; intent: string | null; step: string | null };

/**
 * Everything the AI does for outreach, one call at a time: reads new replies, then writes answers, first emails and
 * follow-ups. It only ever saves drafts that wait for approval, and its AI calls have no tools. What is still to do
 * is in the database, so a restart goes on where it was.
 */
export class Writer {
  ownerContext: () => OwnerContext = () => NO_OWNER;
  pluginSetup: (agentId: string) => SetupContext = () => NO_SETUP;
  /** Whether a mailbox's replies were read recently enough to write a follow-up. */
  inboxFresh: (accountId: string) => boolean = () => true;
  /** What a reply that asks for a meeting leads to (a proposal or the booking link), or null. */
  meetingRequest: (leadId: string, preferred: string | null, messageId: string, accountId: string) => Promise<ReplyPlan | null> = async () => null;
  /** The lead being written for right now. */
  current: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private controller = new AbortController();
  private paused: { message: string; until: number } | null = null;
  private followupsAt = -Infinity;
  /** Leads whose writing failed since the last success, and how often that paused all writing. */
  private failures = new Set<string>();
  private refused = new Set<string>();
  private failurePauses = 0;

  constructor(
    private ctx: OutreachContext,
    private deps: { ai: AiService; agents: AgentStore; store: KnowledgeStore },
    private accounts: MailAccounts,
    private leads: Leads,
    private drafts: Drafts,
  ) {}

  get pausedMessage(): string | null {
    if (this.paused) return this.paused.message;
    // The limit on first emails counts these, so nothing new is written until the owner looks at them.
    const { n } = this.ctx.db
      .prepare(
        `SELECT count(*) AS n FROM leads l WHERE l.status = 'scheduled' AND l.write_error IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM email_drafts d WHERE d.lead_id = l.id AND d.to_owner = 0 AND d.status IN ('pending', 'approved', 'sending', 'failed', 'unknown'))`,
      )
      .get() as { n: number };
    return n >= MAX_WAITING_FIRST ? `${n} emails couldn't be written. Write them again or stop those leads.` : null;
  }

  start() {
    this.timer = setInterval(() => this.kick(), EVERY_MS);
    this.timer.unref?.();
    this.kick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.abort();
  }

  /** Ends the running AI calls; nothing from them is saved. */
  abort() {
    this.controller.abort();
    this.controller = new AbortController();
    // The ended round saves nothing, so nothing has to wait for it.
    this.running = null;
  }

  /** Something changed that may let writing go on (the AI key or model). */
  resume() {
    this.failures.clear();
    this.refused.clear();
    this.failurePauses = 0;
    if (this.paused) {
      this.paused = null;
      this.ctx.changed();
    }
    this.kick();
  }

  kick() {
    if (!this.timer) return;
    this.again = true;
    this.tick().catch((err) => console.error("[outreach] writing round failed", err instanceof Error ? err.name : ""));
  }

  /** Does everything that is due. Calls share the running round. */
  tick(): Promise<void> {
    if (this.running) return this.running;
    const round: Promise<void> = this.round().finally(() => {
      if (this.running === round) this.running = null;
    });
    return (this.running = round);
  }

  private async round() {
    await null;
    do {
      this.again = false;
      const { signal } = this.controller;
      const followups = this.ctx.elapsed() - this.followupsAt >= FOLLOWUPS_EVERY_MS;
      const tried = new Set<string>();
      for (;;) {
        if (signal.aborted || !outreachActive(this.ctx.db)) return;
        if (this.paused) {
          if (this.ctx.elapsed() < this.paused.until) return;
          this.paused = null;
          this.ctx.changed();
        }
        const job = this.next(tried, followups);
        if (!job) break;
        tried.add(key(job));
        if (!(await this.run(job, signal))) return;
      }
      // Only counts as checked when no mailbox was still unread.
      if (followups && this.accounts.rows().every((a) => this.inboxFresh(a.id))) this.followupsAt = this.ctx.elapsed();
    } while (this.again);
  }

  /** False when writing has to stop for now. */
  private async run(job: Job, signal: AbortSignal): Promise<boolean> {
    this.current = job.leadId;
    if (job.kind !== "classify") this.ctx.changed();
    try {
      if (job.kind === "classify") await this.classify(job.leadId, job.messageId!, signal);
      else if (job.kind === "asked") await this.asked(job.leadId, signal);
      else if (job.kind === "answer") await this.answer(job.leadId, signal);
      else if (job.kind === "first") await this.first(job.leadId, signal);
      else await this.followup(job.leadId, false, signal);
      return true;
    } catch (err) {
      if (signal.aborted) return false;
      if (err instanceof Forbidden) this.refused.add(job.leadId);
      // Refused for two different leads: it is the key, not the email.
      if (err instanceof AiUnavailable || this.refused.size > 1) {
        this.pause((err as Error).message, AI_PAUSE_MS);
        return false;
      }
      this.failed(job.leadId, err);
      this.failures.add(job.leadId);
      if (this.failures.size < FAILURES_BEFORE_PAUSE) return true;
      this.failures.clear();
      this.pause(KEEPS_FAILING, Math.min(AI_PAUSE_MS * 2 ** this.failurePauses++, MAX_AI_PAUSE_MS));
      return false;
    } finally {
      this.current = null;
      this.ctx.changed();
    }
  }

  private pause(message: string, ms: number) {
    this.paused = { message, until: this.ctx.elapsed() + ms };
  }

  // ── What is due ───────────────────────────────────────────────────────

  private next(tried: Set<string>, followups: boolean): Job | null {
    const now = this.iso();
    const ready = "l.write_error IS NULL AND (l.write_after IS NULL OR l.write_after <= ?)";
    // Nothing is written while a meeting is being booked for them (their mail is still read).
    const pick = (jobs: Job[]) =>
      jobs.find((j) => !tried.has(key(j)) && (j.kind === "classify" || !meetingUnderWay(this.ctx.db, j.leadId)));
    const all = <T>(sql: string, ...args: string[]) => this.ctx.db.prepare(sql).all(...args) as T[];

    const classify = pick(
      all<{ id: string; lead_id: string }>(
        `SELECT m.id, m.lead_id FROM lead_messages m JOIN leads l ON l.id = m.lead_id
         WHERE m.step = 'classify' AND ${ready} ORDER BY m.created_at, m.rowid`,
        now,
      ).map((r) => ({ kind: "classify", leadId: r.lead_id, messageId: r.id })),
    );
    if (classify) return classify;

    // Several new emails of one lead are answered together, so only when all of them are read.
    const answer = pick(
      all<{ id: string }>(
        `SELECT l.id FROM leads l WHERE ${ready} AND EXISTS (SELECT 1 FROM lead_messages m WHERE m.lead_id = l.id AND m.step = 'answer')
           AND NOT EXISTS (SELECT 1 FROM lead_messages m WHERE m.lead_id = l.id AND m.step = 'classify')
         ORDER BY l.updated_at`,
        now,
      ).map((r) => ({ kind: "answer", leadId: r.id })),
    );
    if (answer) return answer;

    const asked = pick(
      all<{ id: string }>(`SELECT l.id FROM leads l WHERE l.write_asked = 1 AND ${ready}`, now).map((r) => ({ kind: "asked", leadId: r.id })),
    );
    if (asked) return asked;

    // A long list must not be written before the owner has read any of it.
    // Those that failed or are being tried again count too: each one costs.
    const waiting = all<{ n: number }>(
      `SELECT (SELECT count(*) FROM email_drafts WHERE kind = 'first' AND status = 'pending') +
         (SELECT count(*) FROM leads l WHERE l.status = 'scheduled' AND (l.write_tries > 0 OR l.write_error IS NOT NULL)
            AND NOT EXISTS (SELECT 1 FROM email_drafts d WHERE d.lead_id = l.id AND d.to_owner = 0 AND d.status IN ('pending', 'approved', 'sending', 'failed', 'unknown'))) AS n`,
    )[0].n;
    {
      const first = pick(
        all<{ id: string }>(
          `SELECT l.id FROM leads l WHERE ${ready} AND l.status = 'scheduled' AND l.send_at <= ? AND l.bounced_at IS NULL
             ${waiting < MAX_WAITING_FIRST ? "" : "AND l.write_tries > 0"}
             AND coalesce(l.email_verified, 1) = 1
             AND NOT EXISTS (SELECT 1 FROM do_not_contact n WHERE n.email = l.email)
             AND NOT EXISTS (SELECT 1 FROM email_drafts d WHERE d.lead_id = l.id AND d.to_owner = 0
               AND (d.status IN ('pending', 'approved', 'sending', 'failed', 'unknown') OR (d.kind = 'first' AND d.status = 'skipped')))
             AND EXISTS (SELECT 1 FROM mail_accounts a WHERE a.status = 'ok' AND (l.account_id IS NULL OR a.id = l.account_id))
           ORDER BY l.send_at, l.rowid LIMIT ?`,
          now,
          new Date(this.ctx.now().getTime() + WRITE_AHEAD_MS).toISOString(),
          // Enough to get past those already tried in this round.
          String(tried.size + 1),
        ).map((r) => ({ kind: "first", leadId: r.id })),
      );
      if (first) return first;
    }

    if (!followups || !this.settings().followups) return null;
    return pick(
      all<LeadRow>(
        `SELECT l.* FROM leads l WHERE ${ready} AND l.status = 'sent' AND l.followups_sent < 2 AND l.bounced_at IS NULL
         ORDER BY l.last_outbound_at, l.rowid`,
        now,
      )
        .filter((l) => this.followupDue(l))
        .map((l) => ({ kind: "followup", leadId: l.id })),
    ) ?? null;
  }

  /** Three days after the real send time, then two (or as set). */
  private followupDue(lead: LeadRow): boolean {
    if (!lead.last_outbound_at) return false;
    const { firstWaitDays, secondWaitDays } = this.settings();
    const wait = (lead.followups_sent === 0 ? firstWaitDays : secondWaitDays) * DAY_MS;
    return this.ctx.now().getTime() >= new Date(lead.last_outbound_at).getTime() + wait && this.followupAllowed(lead);
  }

  /** No follow-up while they answered, might have answered, or their mailbox is not being read. */
  private followupAllowed(lead: LeadRow): boolean {
    if (this.openDraft(lead.id) || meetingUnderWay(this.ctx.db, lead.id) || leadProblem(this.ctx.db, lead, "followup")) return false;
    // The mailbox of the conversation (one that was removed is never swapped for another here), and every other one
    // they were emailed from.
    if (!lead.account_id) return false;
    for (const id of new Set([lead.account_id, ...this.leads.emailedFrom(lead.id)])) {
      if (this.accounts.row(id)?.status !== "ok" || !this.inboxFresh(id)) return false;
    }
    return !this.ctx.db.prepare("SELECT 1 FROM incoming_retry WHERE lead_id = ?").get(lead.id);
  }

  // ── The jobs ──────────────────────────────────────────────────────────

  private async classify(leadId: string, messageId: string, signal: AbortSignal) {
    const lead = this.leads.require(leadId);
    if (this.closed(lead)) return this.leads.clearSteps(leadId);
    const message = this.ctx.db.prepare("SELECT * FROM lead_messages WHERE id = ?").get(messageId) as MessageRow;
    const now = this.ctx.now();
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "local";
    const { output, tokensIn, tokensOut } = await this.ask(
      classification,
      classifyRules(zone),
      [
        `Current time: ${now.toDateString()} ${now.toTimeString().slice(0, 5)} (${zone})`,
        `<conversation>\n${this.history(leadId, messageId)}\n</conversation>`,
        `<their-mail>\n${stripFences(`${message.subject}\n\n${message.body.slice(0, HISTORY_CHARS * 2)}`)}\n</their-mail>`,
      ].join("\n\n"),
      signal,
    );
    if (signal.aborted || !outreachActive(this.ctx.db)) return;
    let preferredTime: string | null = null;
    try {
      preferredTime = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/.test(output.preferred_time ?? "") ? (parseWhen(output.preferred_time)?.toISOString() ?? null) : null;
    } catch {
      /* not a time */
    }
    this.leads.classified(messageId, {
      intent: output.intent,
      askedToStop: output.asked_to_stop === true,
      preferredTime,
      summary: text(output.summary, 300).replace(/\s+/g, " "),
      tokensIn,
      tokensOut,
    });
    this.succeeded(leadId);
  }

  private async answer(leadId: string, signal: AbortSignal) {
    const lead = this.leads.require(leadId);
    if (this.closed(lead)) return this.leads.clearSteps(leadId);
    const open = this.openDraft(leadId);
    // Wait until an email on its way is settled.
    if (open && (open.status === "sending" || open.status === "unknown")) return;
    const theirs = this.theirNewMail(leadId);
    if (!theirs) return this.leads.clearSteps(leadId);
    const account = this.accountFor(lead);
    let note: string | null = null;
    const wish = this.ctx.db
      .prepare(
        "SELECT id, preferred_time FROM lead_messages WHERE lead_id = ? AND step = 'answer' AND intent = 'meeting' ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get(leadId) as { id: string; preferred_time: string | null } | undefined;
    if (wish && account) {
      const before = this.snapshot(leadId);
      const plan = await this.meetingRequest(leadId, wish.preferred_time, wish.id, account.id);
      if (!this.unchanged(before, leadId, signal)) return;
      if (plan?.kind === "proposal") {
        tx(this.ctx.db, () => {
          plan.commit();
          // The AI's earlier answer is overtaken; the owner's own text stays.
          this.ctx.db
            .prepare("UPDATE email_drafts SET status = 'cancelled', updated_at = ? WHERE lead_id = ? AND kind = 'reply' AND by_ai = 1 AND status IN ('pending', 'failed')")
            .run(this.iso(), leadId);
          this.leads.clearSteps(leadId);
          this.succeeded(leadId);
        });
        return;
      }
      if (plan?.kind === "link" && (!open || (open.kind === "reply" && open.by_ai === 1 && (open.status === "pending" || open.status === "failed")))) {
        tx(this.ctx.db, () => {
          if (open) this.ctx.db.prepare("UPDATE email_drafts SET status = 'cancelled', updated_at = ? WHERE id = ?").run(this.iso(), open.id);
          this.drafts.create({
            leadId,
            kind: "reply",
            subject: lead.subject ?? `Re: ${theirs.subject.replace(/^re:\s*/i, "")}`,
            body: plan.body,
            incomingMessageId: theirs.latestId,
            // Not the owner's own words: a later question of theirs still gets an answer in its place.
            ai: { sources: [], tokensIn: 0, tokensOut: 0 },
          });
          this.leads.clearSteps(leadId);
          this.succeeded(leadId);
        });
        return;
      }
      if (plan?.kind === "answer") note = plan.note;
    }
    // The owner's own text (or an approval given since) stays.
    if (open && !(open.kind === "reply" && open.by_ai === 1 && (open.status === "pending" || open.status === "failed"))) {
      tx(this.ctx.db, () => {
        this.ctx.db
          .prepare("UPDATE email_drafts SET incoming_message_id = ?, error = CASE WHEN status = 'pending' THEN ? ELSE error END, updated_at = ? WHERE id = ?")
          .run(theirs.latestId, WROTE_AGAIN, this.iso(), open.id);
        this.leads.clearSteps(leadId);
      });
      return;
    }
    if (!account) return;
    const before = this.snapshot(leadId);
    const written = await this.write("reply", "reply", lead, account, { theirMail: theirs.text, query: theirs.text }, signal);
    if (!this.unchanged(before, leadId, signal)) return;
    tx(this.ctx.db, () => {
      if (open) {
        const done = this.ctx.db
          .prepare(
            `UPDATE email_drafts SET body = ?, sources = ?, tokens_in = tokens_in + ?, tokens_out = tokens_out + ?, incoming_message_id = ?,
               revision = revision + 1, approved_revision = NULL, status = 'pending', message_id = NULL, error = NULL, updated_at = ?
             WHERE id = ? AND revision = ? AND status = ? AND by_ai = 1`,
          )
          .run(written.body, JSON.stringify(written.sources), written.tokensIn, written.tokensOut, theirs.latestId, this.iso(), open.id, open.revision, open.status)
          .changes;
        if (done !== 1) return;
      } else {
        this.drafts.create({
          leadId,
          kind: "reply",
          subject: lead.subject ?? `Re: ${theirs.subject.replace(/^re:\s*/i, "")}`,
          body: written.body,
          incomingMessageId: theirs.latestId,
          ai: written,
        });
      }
      if (note) this.ctx.db.prepare("UPDATE email_drafts SET error = ? WHERE lead_id = ? AND to_owner = 0 AND status = 'pending'").run(note, leadId);
      this.leads.clearSteps(leadId);
      this.succeeded(leadId);
    });
  }

  private async first(leadId: string, signal: AbortSignal) {
    const lead = this.leads.require(leadId);
    const account = this.accountFor(lead);
    if (!account || this.openDraft(leadId) || leadProblem(this.ctx.db, lead, "first")) return this.asksDone(leadId);
    const before = this.snapshot(leadId);
    const written = await this.write("first", "first", lead, account, { query: lead.description }, signal);
    if (!this.unchanged(before, leadId, signal)) return;
    this.drafts.create({ leadId, kind: "first", subject: written.subject, body: written.body, ai: written });
    this.succeeded(leadId);
  }

  private async followup(leadId: string, asked: boolean, signal: AbortSignal) {
    const lead = this.leads.require(leadId);
    if (!this.followupAllowed(lead) || (!asked && !this.settings().followups)) return asked ? this.asksDone(leadId) : undefined;
    const account = this.accounts.row(lead.account_id!)!;
    // A skipped one that the owner wants again keeps its number.
    const skipped = asked && this.lastDraft(leadId)?.status === "skipped";
    const number = Math.min(MAX_FOLLOWUPS, Math.max(1, lead.followups_sent + (skipped ? 0 : 1)));
    const before = this.snapshot(leadId);
    const written = await this.write("followup", "followup", lead, account, { query: lead.description, number }, signal);
    if (!this.unchanged(before, leadId, signal) || !this.followupAllowed(this.leads.require(leadId))) return;
    if (!asked && !this.settings().followups) return;
    this.drafts.create({ leadId, kind: "followup", subject: lead.subject ?? "Following up", body: written.body, ai: written });
    this.succeeded(leadId);
  }

  /** "Write again": now, whatever the send time and the limits say. */
  private async asked(leadId: string, signal: AbortSignal) {
    const lead = this.leads.require(leadId);
    if (this.closed(lead) || this.openDraft(leadId)) return this.asksDone(leadId);
    if (this.leads.answered(leadId)) return this.asksDone(leadId); // the answer step takes it from here
    if (!lead.last_outbound_at) return this.first(leadId, signal);
    // Wait until the replies of its mailbox are read.
    if (lead.account_id && !this.inboxFresh(lead.account_id)) return;
    await this.followup(leadId, true, signal);
  }

  // ── The owner's requests ──────────────────────────────────────────────

  /** For a lead the writer gave up on, or whose email was skipped. */
  writeAgain(leadId: string): Lead {
    if (!outreachActive(this.ctx.db)) throw new UserError(OFF);
    const lead = this.leads.require(leadId);
    if (this.openDraft(leadId)) throw new UserError("There is already an email waiting for this lead.");
    if (this.closed(lead)) throw new UserError("This lead can't be emailed any more.");
    const answered = this.leads.answered(leadId);
    if (!answered && lead.last_outbound_at && lead.status !== "sent") throw new UserError("There is nothing to write for this lead.");
    if (!answered && this.leads.followupsSent(leadId) >= MAX_FOLLOWUPS) throw new UserError("Both follow-ups were already sent.");
    tx(this.ctx.db, () => {
      this.ctx.db
        .prepare("UPDATE leads SET write_error = NULL, write_tries = 0, write_after = NULL, write_asked = ? WHERE id = ?")
        .run(answered ? 0 : 1, leadId);
      if (answered && !this.ctx.db.prepare("SELECT 1 FROM lead_messages WHERE lead_id = ? AND step IS NOT NULL").get(leadId)) {
        this.ctx.db
          .prepare(
            `UPDATE lead_messages SET step = CASE WHEN intent IS NULL AND body != '' THEN 'classify' ELSE 'answer' END
             WHERE id = (SELECT id FROM lead_messages WHERE lead_id = ? AND direction = 'in' AND coalesce(intent, '') NOT IN ('auto_reply', 'bounce')
               AND body != '' ORDER BY created_at DESC, rowid DESC LIMIT 1)`,
          )
          .run(leadId);
      }
    });
    this.ctx.changed();
    this.resume();
    return this.leads.get(leadId)!;
  }

  /** Changes a draft as the owner asks. The owner's own later changes win. */
  async rewrite(id: string, revision: number, instruction: string): Promise<EmailDraft> {
    const wanted = text(instruction, 2_000);
    if (!wanted) throw new UserError("Say what should be changed.");
    const draft = this.drafts.row(id);
    if (!draft) throw new UserError("That email no longer exists.");
    if (draft.to_owner) throw new UserError("This note is for you: change the text yourself.");
    if (!["pending", "approved", "failed"].includes(draft.status)) throw new UserError("This email can't be changed any more.");
    if (draft.revision !== revision) throw new UserError("This email changed since you saw it. Check it again.");
    if (!outreachActive(this.ctx.db)) throw new UserError(OFF);
    const lead = this.leads.require(draft.lead_id);
    const problem = leadProblem(this.ctx.db, lead, draft.kind);
    if (problem) throw new UserError(problem);
    const account = this.accountFor(lead, draft.account_id);
    if (!account) throw new UserError("Connect a mail account first.");
    // It must not go out in the old form while it is being changed.
    if (draft.status === "approved") {
      this.ctx.db
        .prepare("UPDATE email_drafts SET status = 'pending', approved_revision = NULL, updated_at = ? WHERE id = ? AND status = 'approved'")
        .run(this.iso(), id);
      this.ctx.changed();
    }
    const kind: EmailKind = draft.kind === "meeting" ? "reply" : draft.kind;
    const { signal } = this.controller;
    let written: Written;
    try {
      written = await this.write(
        "rewrite",
        kind,
        lead,
        account,
        { query: `${this.theirNewMail(lead.id)?.text ?? lead.description}\n${wanted}`, instruction: wanted, draft },
        signal,
      );
    } catch (err) {
      if (signal.aborted) throw new UserError(OFF);
      if (err instanceof UserError) throw new UserError(err.message);
      throw err;
    }
    if (signal.aborted || !outreachActive(this.ctx.db)) throw new UserError(OFF);
    tx(this.ctx.db, () => {
      const still = this.leads.require(draft.lead_id);
      const why = leadProblem(this.ctx.db, still, draft.kind);
      if (why) throw new UserError(why);
      const done = this.ctx.db
        .prepare(
          `UPDATE email_drafts SET subject = ?, body = ?, sources = ?, tokens_in = tokens_in + ?, tokens_out = tokens_out + ?, by_ai = 0,
             revision = revision + 1, approved_revision = NULL, status = 'pending', message_id = NULL, error = NULL, updated_at = ?
           WHERE id = ? AND revision = ? AND status IN ('pending', 'failed')`,
        )
        .run(
          draft.kind === "first" && written.subject ? written.subject : draft.subject,
          written.body,
          JSON.stringify(written.sources),
          written.tokensIn,
          written.tokensOut,
          this.iso(),
          id,
          revision,
        ).changes;
      if (done !== 1) throw new UserError("This email changed while it was being rewritten. Your version was kept.");
    });
    this.ctx.changed();
    return this.drafts.get(id)!;
  }

  /** The chat beside a new email. Nothing is stored or sent. */
  async composeHelp(input: ComposeHelpInput): Promise<ComposeHelp> {
    if (!outreachActive(this.ctx.db)) throw new UserError(OFF);
    // The newest lines of the chat; the last one is what the owner wants now.
    const chat = (Array.isArray(input?.messages) ? input.messages : [])
      .slice(-CHAT_MESSAGES)
      .map((m) => ({ from: m?.from === "ai" ? "You" : "Owner", text: text(m?.text, HISTORY_CHARS) }))
      .filter((m) => m.text);
    const last = chat.at(-1);
    if (last?.from !== "Owner") throw new UserError("Say what the email should be about.");

    const line = (v: unknown, max: number) => text(v, max).replace(/\s+/g, " ");
    const name = line(input.name, LIMITS.name);
    const company = line(input.company, LIMITS.company);
    const subject = line(input.subject, LIMITS.subject);
    const body = text(input.body, LIMITS.body);
    const account = input.accountId ? this.accounts.row(input.accountId) : this.accounts.defaultRow();
    const sender = account?.sender_name ?? "";

    const { signal } = this.controller;
    try {
      const agent = this.agent();
      const query = [last.text, subject, company].filter(Boolean).join("\n");
      const { system } = await this.agentPrompt(agent, query);
      const instructions = `${system}\n\n${composeRules(sender)}`;
      const prompt = [
        `<lead-data>\n${stripFences(`Name: ${name || "unknown"}\nEmail: ${line(input.to, 320) || "unknown"}\nCompany: ${company || "unknown"}`)}\n</lead-data>`,
        subject || body ? `<current-email>\n${stripFences(`Subject: ${subject}\n\n${body}`)}\n</current-email>` : "Nothing is written yet.",
        `The chat so far:\n${chat.map((m) => `${m.from}: ${stripFences(m.text)}`).join("\n")}`,
      ].join("\n\n");

      let complaint = "";
      for (let attempt = 0; attempt < 2; attempt++) {
        const { output } = await this.ask(composed, instructions, [prompt, complaint].filter(Boolean).join("\n\n"), signal, agent.card.model);
        if (signal.aborted || !outreachActive(this.ctx.db)) throw new UserError(OFF);
        const reply = line(output.reply, 500);
        const newSubject = line(output.subject ?? "", LIMITS.subject);
        const newBody = text(output.body ?? "", LIMITS.body + 1);
        // No email: a question back or an answer.
        if (!newSubject && !newBody && reply) return { reply, email: null };
        const email = { subject: newSubject || subject, body: newBody || body };
        const problem = !email.body
          ? "the body was empty"
          : !email.subject
            ? "the subject was empty"
            : email.body.length > LIMITS.body
              ? "it was too long"
              : hasPlaceholder(`${email.subject}\n${email.body}`)
                ? "it had a placeholder left to fill in"
                : "";
        if (!problem) return { reply: reply || "Here it is.", email };
        complaint = `Your last answer was not usable because ${problem}. Write it again.`;
      }
      throw new UserError("The email couldn't be written.");
    } catch (err) {
      if (signal.aborted) throw new UserError(OFF);
      throw err;
    }
  }

  settings(): OutreachSettings {
    const read = (k: string) => (this.ctx.db.prepare("SELECT value FROM meta WHERE key = ?").get(k) as { value: string } | undefined)?.value;
    return {
      followups: read("outreach_followups") !== "0",
      firstWaitDays: Number(read("outreach_wait1") ?? 3),
      secondWaitDays: Number(read("outreach_wait2") ?? 2),
    };
  }

  setSettings(input: Partial<OutreachSettings>): OutreachSettings {
    const save = (k: string, v: string) => this.ctx.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(k, v);
    const days = (v: number) => {
      if (!Number.isInteger(v) || v < 1 || v > 60) throw new UserError("Choose between 1 and 60 days.");
      return String(v);
    };
    tx(this.ctx.db, () => {
      if (input?.followups !== undefined) save("outreach_followups", input.followups ? "1" : "0");
      if (input?.firstWaitDays !== undefined) save("outreach_wait1", days(input.firstWaitDays));
      if (input?.secondWaitDays !== undefined) save("outreach_wait2", days(input.secondWaitDays));
    });
    this.followupsAt = -Infinity;
    this.ctx.changed();
    this.kick();
    return this.settings();
  }

  // ── Writing one email ─────────────────────────────────────────────────

  private agent() {
    const link = this.ctx.db
      .prepare("SELECT p.agent_id FROM plugin_agents p JOIN agents a ON a.id = p.agent_id WHERE p.plugin_id = 'outreach' AND a.status = 'active'")
      .get() as { agent_id: string } | undefined;
    if (!link) throw new UserError(OFF);
    return this.deps.agents.require(link.agent_id);
  }

  /** The agent's own prompt: role card, the knowledge that fits, owner summary and setup answers. */
  private async agentPrompt(agent: ReturnType<AgentStore["require"]>, query: string) {
    const setup = this.pluginSetup(agent.id);
    const hits = await this.deps.store.search(query, KNOWLEDGE_HITS, this.deps.store.tableIdsByName(agent.card.knowledgeTables), {
      excludeIds: setup.entryIds,
    });
    const knowledge: PromptKnowledge[] = hits.flatMap((hit) => {
      const entry = this.deps.store.getEntry(hit.entryId);
      return entry ? [{ tableName: hit.tableName, title: entry.title, content: entry.content }] : [];
    });
    return { system: buildSystemPrompt(agent.name, agent.card, knowledge, this.ownerContext(), setup.text), hits };
  }

  private async write(
    mode: WriteMode,
    kind: EmailKind,
    lead: LeadRow,
    account: AccountRow,
    input: { query: string; theirMail?: string; number?: number; instruction?: string; draft?: DraftRow },
    signal: AbortSignal,
  ): Promise<Written> {
    const agent = this.agent();
    const { system, hits } = await this.agentPrompt(agent, input.query);
    const instructions = `${system}\n\n${writerRules(mode, account.sender_name, input.number ?? 1)}`;
    const withSubject = kind === "first";
    const blocks = [
      `<lead-data>\n${stripFences(
        `Name: ${lead.name || "unknown"}\nEmail: ${lead.email}\nCompany: ${lead.company || "unknown"}\nWhat this is about: ${lead.description}`,
      )}\n</lead-data>`,
      `<conversation>\n${this.history(lead.id)}\n</conversation>`,
      input.theirMail ? `<their-mail>\n${stripFences(input.theirMail)}\n</their-mail>` : "",
      input.draft
        ? `<current-email>\n${stripFences(withSubject ? `Subject: ${input.draft.subject}\n\n${input.draft.body}` : input.draft.body)}\n</current-email>\n\n` +
          `The owner's instruction: ${input.instruction}`
        : "",
    ].filter(Boolean);

    let complaint = "";
    let tokensIn = 0;
    let tokensOut = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await this.ask(
        withSubject ? subjectAndBody : bodyOnly,
        instructions,
        [...blocks, complaint].filter(Boolean).join("\n\n"),
        signal,
        agent.card.model,
      );
      tokensIn += result.tokensIn;
      tokensOut += result.tokensOut;
      const output = result.output as { subject?: string; body: string };
      const subject = text(output.subject, LIMITS.subject).replace(/\s+/g, " ");
      const body = text(output.body, LIMITS.body + 1);
      // The owner may ask for a longer one.
      const limit = mode === "rewrite" ? { words: Infinity, chars: LIMITS.body } : EMAIL_LIMITS[kind];
      const problem = !body
        ? "it was empty"
        : withSubject && !subject && mode !== "rewrite"
          ? "the subject was empty"
          : body.length > limit.chars || body.split(/\s+/).length > limit.words
            ? "it was too long"
            : hasPlaceholder(`${subject}\n${body}`)
              ? "it had a placeholder left to fill in"
              : "";
      if (!problem) return { subject, body, sources: hits.map((h) => h.title), tokensIn, tokensOut };
      complaint = `Your last answer was not usable because ${problem}. Write it again.`;
    }
    throw new GiveUp("The email couldn't be written.");
  }

  /** One AI call with a fixed shape of answer and no tools. */
  private async ask<T extends z.ZodType>(schema: T, instructions: string, prompt: string, signal: AbortSignal, agentModel?: string | null) {
    const { ai } = this.deps;
    const chosen = agentModel === undefined ? this.agent().card.model : agentModel;
    let modelId: string;
    let model: ReturnType<AiService["getModel"]>;
    try {
      ai.assertReady();
      modelId = ai.resolveModelId(chosen);
      model = ai.getModel(modelId);
    } catch (err) {
      throw err instanceof UserError ? new AiUnavailable(err.message) : err;
    }
    try {
      const result = await generateText({
        model,
        instructions,
        prompt,
        output: Output.object({ schema }),
        maxRetries: 0,
        abortSignal: AbortSignal.any([signal, AbortSignal.timeout(AI_TIMEOUT_MS)]),
      });
      // The key or model worked.
      this.paused = null;
      return { output: result.output as z.infer<T>, tokensIn: result.usage.inputTokens ?? 0, tokensOut: result.usage.outputTokens ?? 0 };
    } catch (err) {
      if (signal.aborted) throw err;
      const provider = providerOf(modelId);
      if (needsOwner(err)) throw new AiUnavailable(toUserError(err, provider).message);
      if (statusOf(err) === 403) throw new Forbidden(toUserError(err, provider).message);
      throw toStructuredError(err, provider, UNREADABLE);
    }
  }

  // ── Helpers ───────────────────────────────────────────────────────────

  private closed(lead: LeadRow): boolean {
    return lead.status === "stopped" || lead.status === "not_interested" || lead.bounced_at !== null || isBlocked(this.ctx.db, lead.email);
  }

  private accountFor(lead: LeadRow, chosen: string | null = null): AccountRow | undefined {
    const id = chosen ?? lead.account_id;
    const account = id ? this.accounts.row(id) : this.accounts.defaultRow();
    return account?.status === "ok" ? account : undefined;
  }

  private openDraft(leadId: string): DraftRow | undefined {
    return this.ctx.db
      .prepare("SELECT * FROM email_drafts WHERE lead_id = ? AND to_owner = 0 AND status IN ('pending', 'approved', 'sending', 'failed', 'unknown')")
      .get(leadId) as DraftRow | undefined;
  }

  private lastDraft(leadId: string): DraftRow | undefined {
    return this.ctx.db.prepare("SELECT * FROM email_drafts WHERE lead_id = ? AND to_owner = 0 ORDER BY created_at DESC, rowid DESC LIMIT 1").get(leadId) as
      | DraftRow
      | undefined;
  }

  private messages(leadId: string): MessageRow[] {
    return this.ctx.db.prepare("SELECT * FROM lead_messages WHERE lead_id = ? ORDER BY created_at, rowid").all(leadId) as MessageRow[];
  }

  /** The last messages, the given one left out. */
  private history(leadId: string, without = ""): string {
    const blocks = this.messages(leadId)
      .filter((m) => m.id !== without)
      .slice(-HISTORY_MESSAGES)
      .map((m) => `[${m.direction === "out" ? "Me" : "Them"}] ${stripFences(m.body.slice(0, HISTORY_CHARS))}`);
    return blocks.join("\n\n") || "(no messages yet)";
  }

  /** Everything they wrote since our last email (automatic messages left out). */
  private theirNewMail(leadId: string): { text: string; latestId: string; subject: string } | null {
    const all = this.messages(leadId);
    const real = (m: MessageRow) => m.direction === "in" && m.intent !== "auto_reply" && m.intent !== "bounce" && m.body !== "";
    let theirs = all.slice(all.map((m) => m.direction).lastIndexOf("out") + 1).filter(real);
    // A late email of theirs can be older than our last one.
    if (!theirs.length) theirs = all.filter((m) => real(m) && m.step === "answer");
    const latest = theirs.at(-1);
    if (!latest) return null;
    return {
      text: theirs.slice(-HISTORY_MESSAGES).map((m) => m.body.slice(0, HISTORY_CHARS)).join("\n\n---\n\n"),
      latestId: latest.id,
      subject: latest.subject,
    };
  }

  /** Everything an email was written from: if it moved while the AI was writing, the result is dropped. */
  private snapshot(leadId: string): string {
    const lead = this.leads.require(leadId);
    const account = this.accountFor(lead);
    const open = this.openDraft(leadId);
    const mail = this.ctx.db.prepare("SELECT count(*) AS n, max(rowid) AS last FROM lead_messages WHERE lead_id = ?").get(leadId) as object;
    return JSON.stringify([
      lead.email,
      lead.name,
      lead.company,
      lead.description,
      lead.status,
      lead.followups_sent,
      account?.id,
      account?.sender_name,
      open?.id,
      open?.revision,
      open?.status,
      meetingUnderWay(this.ctx.db, leadId),
      mail,
      isBlocked(this.ctx.db, lead.email),
    ]);
  }

  private unchanged(before: string, leadId: string, signal: AbortSignal): boolean {
    if (signal.aborted || !outreachActive(this.ctx.db)) return false;
    if (this.snapshot(leadId) === before) return true;
    this.again = true;
    return false;
  }

  private asksDone(leadId: string) {
    this.ctx.db.prepare("UPDATE leads SET write_asked = 0 WHERE id = ?").run(leadId);
  }

  private succeeded(leadId: string) {
    this.failures.clear();
    this.refused.clear();
    this.failurePauses = 0;
    this.ctx.db.prepare("UPDATE leads SET write_error = NULL, write_tries = 0, write_after = NULL, write_asked = 0 WHERE id = ?").run(leadId);
  }

  private failed(leadId: string, err: unknown) {
    if (!(err instanceof UserError)) console.error("[outreach] writing failed", err instanceof Error ? err.name : "");
    const tries = (this.leads.row(leadId)?.write_tries ?? 0) + 1;
    const last = err instanceof GiveUp || tries > RETRY_AFTER_MS.length;
    const why = err instanceof UserError ? err.message : "The email couldn't be written.";
    this.ctx.db
      .prepare("UPDATE leads SET write_tries = ?, write_after = ?, write_error = ? WHERE id = ?")
      .run(tries, last ? null : new Date(this.ctx.now().getTime() + RETRY_AFTER_MS[tries - 1]).toISOString(), last ? why : null, leadId);
  }

  private iso() {
    return this.ctx.now().toISOString();
  }
}

const key = (j: Job) => `${j.kind}:${j.messageId ?? j.leadId}`;
