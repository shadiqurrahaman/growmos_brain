import type { DashboardActivity, DashboardComing, DashboardEvent, DashboardMetric, DashboardRange, OutreachDashboard, ReplyIntent } from "@growmos/shared";
import type { MailAccounts } from "./accounts";
import { localMidnight, outreachActive, type OutreachContext } from "./common";
import type { Writer } from "./writer";

type Row = { lead_id: string; direction: "in" | "out"; kind: string; intent: string | null; created_at: string };
type Booked = { lead_id: string; created_at: string };

const DAY_MS = 86_400_000;
const TREND_POINTS = 12;
const MAX_WEEKS = 26;
const RECENT = 6;
const DAYS: Record<DashboardRange, number | null> = { "7": 7, "30": 30, all: null };

const isReply = (m: Row) => m.direction === "in" && m.intent !== "auto_reply" && m.intent !== "bounce";
const isFirst = (m: Row) => m.direction === "out" && m.kind === "first";
const addDays = (d: Date, days: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
const rate = (part: number, whole: number) => (whole ? Math.round((1000 * part) / whole) / 10 : 0);

/** The numbers of the Outreach dashboard. Only reads. */
export class Dashboard {
  constructor(
    private ctx: OutreachContext,
    private accounts: MailAccounts,
    private writer: Writer,
  ) {}

  read(range: DashboardRange): OutreachDashboard {
    const { db } = this.ctx;
    const chosen: DashboardRange = range in DAYS ? range : "30";
    const days = DAYS[chosen];
    const now = this.ctx.now();
    const messages = db.prepare("SELECT lead_id, direction, kind, intent, created_at FROM lead_messages ORDER BY created_at, rowid").all() as Row[];
    const booked = db.prepare("SELECT lead_id, created_at FROM meetings WHERE status = 'booked' ORDER BY created_at").all() as Booked[];
    const byStatus = new Map((db.prepare("SELECT status, count(*) AS n FROM leads GROUP BY status").all() as { status: string; n: number }[]).map((r) => [r.status, r.n]));
    const leads = [...byStatus.values()].reduce((a, b) => a + b, 0);

    // Whole local days, today included, so the tiles add up to the chart.
    const today = localMidnight(now);
    const first = messages[0] ? new Date(messages[0].created_at) : today;
    const start = days ? addDays(today, 1 - days) : localMidnight(first);
    const end = new Date(now.getTime() + 1);
    const replied = new Set(messages.filter(isReply).map((m) => m.lead_id));
    const window = (from: Date, to: Date) => {
      const inside = (x: { created_at: string }) => x.created_at >= from.toISOString() && x.created_at < to.toISOString();
      const rows = messages.filter(inside);
      const contacted = new Set(rows.filter(isFirst).map((m) => m.lead_id));
      // Of the people first emailed in this time, how many have answered by now: never more than all of them.
      const answered = [...contacted].filter((id) => replied.has(id)).length;
      return { rows, contacted: contacted.size, sent: rows.filter((m) => m.direction === "out").length, answered, rate: rate(answered, contacted.size), meetings: booked.filter(inside).length };
    };
    const current = window(start, end);
    const before = days ? window(addDays(start, -days), start) : null;

    const step = (end.getTime() - start.getTime()) / TREND_POINTS;
    const parts = Array.from({ length: TREND_POINTS }, (_, i) => window(new Date(start.getTime() + i * step), new Date(start.getTime() + (i + 1) * step)));
    const metric = (key: "contacted" | "sent" | "meetings"): DashboardMetric => ({
      value: current[key],
      change: before ? current[key] - before[key] : null,
      trend: parts.map((p) => p[key]),
    });
    let c = 0;
    let a = 0;
    const replyRate: DashboardMetric = {
      value: current.rate,
      // Nobody emailed then: nothing to compare with.
      change: before?.contacted ? Math.round(10 * (current.rate - before.rate)) / 10 : null,
      trend: parts.map((p) => rate((a += p.answered), (c += p.contacted))),
    };

    const types: Record<ReplyIntent, number> = { question: 0, meeting: 0, not_interested: 0, other: 0, auto_reply: 0, bounce: 0 };
    for (const m of current.rows) if (m.direction === "in" && m.intent && m.intent in types) types[m.intent as ReplyIntent]++;

    return {
      range: chosen,
      active: outreachActive(db),
      paused: this.writer.pausedMessage,
      leads,
      contacted: metric("contacted"),
      sent: metric("sent"),
      replyRate,
      replied: current.answered,
      meetings: metric("meetings"),
      waiting: this.waiting(),
      activity: activity(messages, days, today, start),
      pipeline: {
        leads,
        contacted: new Set(messages.filter(isFirst).map((m) => m.lead_id)).size,
        replied: replied.size,
        meeting: new Set(booked.map((m) => m.lead_id)).size,
        notEmailed: byStatus.get("scheduled") ?? 0,
        stopped: byStatus.get("stopped") ?? 0,
        failed: byStatus.get("failed") ?? 0,
      },
      replyTypes: types,
      coming: this.coming(now),
      accounts: this.accounts.list(),
      recent: this.recent(),
    };
  }

  /** What is listed under Emails and Meetings in Approvals. */
  private waiting(): OutreachDashboard["waiting"] {
    const { db } = this.ctx;
    const out = { total: 0, first: 0, reply: 0, followup: 0, meeting: 0 };
    const rows = db.prepare("SELECT kind, count(*) AS n FROM email_drafts WHERE status IN ('pending', 'failed', 'unknown') GROUP BY kind").all() as {
      kind: "first" | "reply" | "followup" | "meeting";
      n: number;
    }[];
    for (const r of rows) out[r.kind] += r.n;
    out.meeting += (
      db
        .prepare(
          `SELECT count(*) AS n FROM meeting_changes WHERE status = 'proposed'
             OR (status = 'approved' AND lead_draft_id IS NULL AND cal_state IN ('failed', 'unknown'))`,
        )
        .get() as { n: number }
    ).n;
    out.total = out.first + out.reply + out.followup + out.meeting;
    return out;
  }

  /** Meetings of the next 7 days; approved emails and follow-ups of the next 48 hours. */
  private coming(now: Date): DashboardComing[] {
    const { db } = this.ctx;
    const soon = new Date(now.getTime() + 2 * DAY_MS);
    const out: DashboardComing[] = [];
    const meetings = db
      .prepare(
        `SELECT m.start_at AS at, m.lead_id, coalesce(nullif(l.name, ''), l.email) AS who FROM meetings m JOIN leads l ON l.id = m.lead_id
         WHERE m.status = 'booked' AND m.end_at > ? AND m.start_at <= ? ORDER BY m.start_at`,
      )
      .all(now.toISOString(), new Date(now.getTime() + 7 * DAY_MS).toISOString()) as { at: string; lead_id: string; who: string }[];
    for (const m of meetings.slice(0, 3)) out.push({ kind: "meeting", at: m.at, count: 1, who: m.who, leadId: m.lead_id });

    const emails = db
      .prepare(
        `SELECT send_at AS at, lead_id, coalesce(nullif(to_name, ''), to_email) AS who FROM email_drafts
         WHERE status = 'approved' AND to_owner = 0 AND send_at <= ? ORDER BY send_at, rowid`,
      )
      .all(soon.toISOString()) as { at: string; lead_id: string; who: string }[];
    if (emails[0]) out.push({ kind: "email", at: emails[0].at, count: emails.length, who: emails[0].who, leadId: emails[0].lead_id });

    const followups = this.writer.followupsUntil(soon);
    if (followups[0]) out.push({ kind: "followup", at: followups[0].at, count: followups.length, who: followups[0].who, leadId: followups[0].leadId });
    return out;
  }

  private recent(): DashboardEvent[] {
    const { db } = this.ctx;
    const who = "coalesce(nullif(l.name, ''), l.email) AS who";
    const mail = db
      .prepare(
        `SELECT m.lead_id, m.direction, m.kind, m.intent, m.subject, substr(m.body, 1, 300) AS body, m.summary, m.created_at AS at, ${who},
           EXISTS (SELECT 1 FROM email_drafts d WHERE d.lead_id = m.lead_id AND d.to_owner = 0 AND d.status = 'pending' AND m.direction = 'in') AS review
         FROM lead_messages m JOIN leads l ON l.id = m.lead_id WHERE NOT (m.direction = 'out' AND m.kind = 'meeting')
         ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`,
      )
      .all(RECENT) as {
      lead_id: string; direction: "in" | "out"; kind: string; intent: ReplyIntent | null; subject: string; body: string; summary: string | null; at: string; who: string; review: number;
    }[];
    const events: DashboardEvent[] = mail.map((m) => ({
      kind: m.direction === "in" ? (m.intent === "bounce" ? "bounce" : "received") : m.kind === "first" || m.kind === "followup" ? m.kind : "reply",
      at: m.at,
      leadId: m.lead_id,
      who: m.who,
      text: (m.direction === "in" ? m.summary || m.body || m.subject : m.subject).replace(/\s+/g, " ").trim().slice(0, 160),
      intent: m.direction === "in" ? m.intent : null,
      review: m.review === 1,
    }));
    const meetings = db
      .prepare(`SELECT m.lead_id, m.start_at, m.created_at AS at, ${who} FROM meetings m JOIN leads l ON l.id = m.lead_id WHERE m.status = 'booked' ORDER BY m.created_at DESC LIMIT ?`)
      .all(RECENT) as { lead_id: string; start_at: string; at: string; who: string }[];
    for (const m of meetings) events.push({ kind: "meeting", at: m.at, leadId: m.lead_id, who: m.who, text: m.start_at, intent: null, review: false });
    const failed = db
      .prepare(
        `SELECT d.lead_id, d.updated_at AS at, d.error, ${who} FROM email_drafts d JOIN leads l ON l.id = d.lead_id
         WHERE d.status IN ('failed', 'unknown') AND d.to_owner = 0 ORDER BY d.updated_at DESC LIMIT ?`,
      )
      .all(RECENT) as { lead_id: string; at: string; error: string | null; who: string }[];
    for (const f of failed) events.push({ kind: "failed", at: f.at, leadId: f.lead_id, who: f.who, text: f.error ?? "", intent: null, review: true });
    return events.sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0)).slice(0, RECENT);
  }
}

/** Sent and replies per day; over all time per week, or per month once that is too many weeks. */
function activity(messages: Row[], days: number | null, today: Date, start: Date): DashboardActivity {
  const monday = (d: Date) => addDays(d, -((d.getDay() + 6) % 7));
  const starts: Date[] = [];
  let unit: DashboardActivity["unit"] = "day";
  if (days) for (let i = 0; i < days; i++) starts.push(addDays(start, i));
  else {
    const weeks = Math.round((monday(today).getTime() - monday(start).getTime()) / (7 * DAY_MS)) + 1;
    if (weeks <= MAX_WEEKS) {
      unit = "week";
      // A few, so that one week is not one lonely bar.
      for (let i = Math.max(weeks, 4) - 1; i >= 0; i--) starts.push(addDays(monday(today), -7 * i));
    } else {
      unit = "month";
      for (let m = new Date(start.getFullYear(), start.getMonth(), 1); m <= today; m = new Date(m.getFullYear(), m.getMonth() + 1, 1)) starts.push(m);
    }
  }
  const points = starts.map((s) => ({ start: s.toISOString(), sent: 0, replies: 0 }));
  let at = 0;
  for (const m of messages) {
    if (!points[0] || m.created_at < points[0].start) continue;
    while (at + 1 < points.length && m.created_at >= points[at + 1].start) at++;
    if (m.direction === "out") points[at].sent++;
    else if (isReply(m)) points[at].replies++;
  }
  return { unit, points };
}
