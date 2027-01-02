import { z } from "zod";
import type { CardField, CardPlan, CardRow, LeadStatus } from "@growmos/shared";
import { UserError } from "../../knowledge";
import type { AgentTool, ToolArgs } from "../../tools";
import { LEFT_OUT } from "../../tools";
import { formatTime } from "./meetingText";
import type { Prepared } from "./meetings";
import type { ToolPlan } from "../../tools";
import { cleanAttachments, cleanEmail, EMAIL_PATTERN, isBlocked, isOwnAddress, LIMITS, newSendTime, parseWhen, text, toInput } from "./common";
import { threadSubject } from "./drafts";
import { STOPPABLE } from "./leads";
import { STATUS_WORDS, type OutreachService } from "./service";
import { COST_NOTE, STATE_REASON } from "./finder/finder";

const MAX_ROWS_PER_CARD = 50;
const PAST = "This time is in the past, so the emails can go out once approved.";
/** What the "Calendar" line of a meeting card says. */
const TAKEN = "That time is taken";
/** The key of a card row that came from a lead search. */
const FOUND = "found:";

const str = (v: unknown, max: number) => text(typeof v === "number" ? String(v) : v, max);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** Rows a card has no room for are said out loud. */
const leftOut = (given: unknown): string[] => {
  const extra = list(given).length - MAX_ROWS_PER_CARD;
  return extra > 0 ? [`Only ${MAX_ROWS_PER_CARD} fit on a card: ${extra} ${LEFT_OUT}`] : [];
};
const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const counted = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const plural = (n: number) => counted(n, "lead");
/** Ids from a list the model gave, or from the ticked rows of a card. */
const idsOf = (v: unknown) => list(v).map((i) => str(typeof i === "object" ? record(i).key : i, 60));

/** The outreach actions, ported from the Outreach Agent: look up leads and results; propose changes. */
export function outreachTools(o: OutreachService, now: () => Date = () => new Date()): AgentTool[] {
  const row = (key: string, cells: Record<string, string>, extra: { ok?: boolean; note?: string; include?: boolean } = {}): CardRow => {
    const ok = extra.ok ?? true;
    return { key, cells, ok, note: extra.note ?? "", include: (extra.include ?? true) && ok };
  };

  // ── Add leads ─────────────────────────────────────────────────────────

  /** Results of a search, given by id, as rows of the card with the page that proves each address. */
  function picked(ids: unknown): unknown[] {
    return list(ids).map((id) => {
      const c = o.finder.candidate(str(id, 60));
      if (!c) return { email: "", name: str(id, 60), company: "", description: "" };
      return { key: `${FOUND}${c.id}`, email: c.email, name: c.contact, company: c.company, description: o.finder.describe(c) };
    });
  }

  /** The search result behind a row. */
  function foundFor(l: Record<string, unknown>) {
    const key = str(l.key, 100);
    return key.startsWith(FOUND) ? o.finder.candidate(key.slice(FOUND.length)) : null;
  }

  function planAdd(args: ToolArgs): CardPlan {
    const people = [...picked(args.candidate_ids), ...list(args.leads)];
    const warnings: string[] = leftOut(people);
    let blocked = "";
    const seen = new Set<string>();
    const rows = people
      .slice(0, MAX_ROWS_PER_CARD)
      .map((item, i) => {
        const l = record(item);
        const email = cleanEmail(l.email);
        const key = str(l.key, 100) || String(i);
        const cells = {
          email,
          name: str(l.name, LIMITS.name),
          company: str(l.company, LIMITS.company),
          description: str(l.description, LIMITS.description),
          proof: "",
        };
        const found = key.startsWith(FOUND) ? o.finder.candidate(key.slice(FOUND.length)) : null;
        // Only the finder says where an address is published, never the model.
        if (found && found.email === email) cells.proof = found.proofUrl ?? "";
        if (found && found.state !== "ready") return row(key, cells, { ok: false, note: STATE_REASON[found.state] });
        if (found && found.email === email && !found.mailChecked) {
          return row(key, cells, { ok: false, note: "Couldn't check that this address can receive email. Add it from the search results." });
        }
        if (!EMAIL_PATTERN.test(email)) return row(key, cells, { ok: false, note: "Not a valid email address" });
        if (isOwnAddress(o.db, email)) return row(key, cells, { ok: false, note: "This is your own address." });
        if (seen.has(email)) return row(key, cells, { ok: false, note: "Listed twice" });
        seen.add(email);
        if (isBlocked(o.db, email)) return row(key, cells, { ok: false, note: "Won't contact: on your do-not-contact list" });
        const status = o.leads.lastStatus(email);
        if (status) {
          // Remembered on the row: ticking it means "add again". A lead added after this card was made is refused.
          return row(key, { ...cells, again: email }, { include: false, note: `Already a lead (${STATUS_WORDS[status]}). Tick to add again.` });
        }
        return row(key, cells, cells.description ? {} : { note: "Add a few words about them", include: false });
      });

    const attachments = Array.isArray(args.attachments) ? args.attachments.map(String).join(", ") : str(args.attachments, 2_000);
    try {
      cleanAttachments(o.filesFolder, attachments);
    } catch (err) {
      blocked = (err as Error).message;
    }

    // A time that can't be used stays in the field as it was given, so it keeps blocking. Never silently "now".
    const given = str(args.send_at, 200);
    let moment: Date | null = null;
    let when = "";
    try {
      moment = parseWhen(given);
      when = moment ? toInput(moment) : "";
    } catch (err) {
      blocked = (err as Error).message;
      when = given;
    }
    if (moment && moment.getTime() < now().getTime() - 5 * 60_000) warnings.push(PAST);

    const accounts = o.accounts.list().filter((a) => a.status === "ok");
    // An address that isn't connected stays too: nothing else is chosen for the owner.
    const from = cleanEmail(args.from_account);
    const unknownFrom = Boolean(from) && !accounts.some((a) => a.email === from);
    if (unknownFrom) blocked = `${from} isn't connected. Choose another account.`;
    if (!accounts.length) warnings.push("Connect a mail account before anything can be sent.");
    if (!rows.length) blocked ||= "No leads given.";

    const ready = rows.filter((r) => r.include).length;
    const fields: CardField[] = [
      {
        name: "leads",
        label: "Leads",
        type: "items",
        value: rows,
        columns: [
          { key: "email", label: "Email", editable: true },
          { key: "name", label: "Name", editable: true },
          { key: "company", label: "Company", editable: true },
          { key: "description", label: "About them", editable: true },
          ...(rows.some((r) => r.cells.proof) ? [{ key: "proof", label: "Published on" }] : []),
        ],
      },
      { name: "send_at", label: "First email not before", type: "datetime", value: when },
      { name: "attachments", label: "Attach files", type: "text", value: attachments, help: "File names in your GrowMos folder" },
      {
        name: "from_account",
        label: "Send from",
        type: "select",
        value: from,
        options: [
          { value: "", label: "Default account" },
          ...accounts.map((a) => ({ value: a.email, label: a.email })),
          ...(unknownFrom ? [{ value: from, label: `${from} (not connected)` }] : []),
        ],
      },
    ];
    return {
      title: "Add leads",
      summary: `${ready} of ${plural(rows.length)} ready. Every email still needs your approval.`,
      fields,
      approveLabel: ready ? `Add ${plural(ready)}` : "Add leads",
      warnings,
      blocked,
    };
  }

  function executeAdd(args: ToolArgs) {
    const account = cleanEmail(args.from_account) ? o.accounts.byEmail(cleanEmail(args.from_account)) : undefined;
    let added = 0;
    const problems: string[] = [];
    for (const item of list(args.leads)) {
      const l = record(item);
      try {
        const result = foundFor(l);
        const email = cleanEmail(l.email);
        // Proven on a page only while the address is the one that was found there.
        const found = result && result.email === email ? result : null;
        if (result && result.state !== "ready") throw new UserError(`${result.email}: ${STATE_REASON[result.state]}`);
        if (found && !found.mailChecked) throw new UserError(`${email}: couldn't check that it can receive email.`);
        if (isOwnAddress(o.db, email)) throw new UserError(`${email} is your own address.`);
        let description = str(l.description, LIMITS.description);
        // The owner changed the address: what was said about the old one doesn't follow it.
        if (result && !found) description = description.split("\n").filter((x) => !/^(Role|Address published on): /.test(x)).join("\n");
        const lead = o.leads.add({
          ...(found ? { sourceUrl: found.proofUrl ?? undefined, emailVerified: true } : {}),
          email: cleanEmail(l.email),
          name: str(l.name, LIMITS.name),
          company: str(l.company, LIMITS.company),
          description,
          sendAt: str(args.send_at, 40),
          attachments: str(args.attachments, 2_000).split(/[;,\n]/),
          accountId: account?.id,
          again: l.again === cleanEmail(l.email),
          createdBy: "agent",
        });
        if (found) o.finder.markAdded(found.id, lead.id);
        added++;
      } catch (err) {
        if (!(err instanceof UserError)) throw err;
        problems.push(err.message);
      }
    }
    const skipped = problems.length ? ` Skipped: ${problems.slice(0, 10).join(" ")}` : "";
    // Nothing done: the card stays open, so it can be corrected.
    if (!added) throw new UserError(`No leads were added.${skipped || " Tick at least one."}`);
    const moment = parseWhen(str(args.send_at, 40));
    const past = moment && moment.getTime() < now().getTime() - 5 * 60_000 ? ` ${PAST}` : "";
    return { result: `Added ${plural(added)}. No email is written until the owner asks.${skipped}${past}`, partly: problems.length > 0 };
  }

  // ── Find new leads on the web ─────────────────────────────────────────

  const searchInput = (args: ToolArgs) => {
    const count = str(args.count, 10);
    return { who: str(args.who, 300), where: str(args.where, 200), count: count ? Number(count) : undefined, wishes: str(args.wishes, 500) };
  };

  function planSearch(args: ToolArgs): CardPlan {
    const input = searchInput(args);
    let blocked = "";
    let count = str(args.count, 10);
    const warnings = [`Uses your AI model and reads company websites. ${COST_NOTE}`];
    try {
      count = String(o.finder.wanted(input).count);
      o.finder.assertOn();
    } catch (err) {
      if (!(err instanceof UserError)) throw err;
      blocked = err.message;
    }
    // What can pass (a search running, today's limit) is not written on the card, where it would still stand the next
    // day: the screen asks for it live, and approving checks it again.
    return {
      title: "Find new leads",
      summary: "Searches the web and lists companies. No lead is added and nothing is sent.",
      fields: [
        { name: "who", label: "Who", type: "text", value: input.who },
        { name: "where", label: "Where", type: "text", value: input.where },
        { name: "count", label: "How many", type: "text", value: count, help: "1 to 25" },
        { name: "wishes", label: "Wishes", type: "text", value: input.wishes },
      ],
      approveLabel: "Start search",
      warnings,
      blocked,
    };
  }

  function executeSearch(args: ToolArgs) {
    o.finder.start(searchInput(args));
    return "The search started. The results appear under Leads; nothing is added until you pick them.";
  }

  // ── One email ─────────────────────────────────────────────────────────

  function planEmail(args: ToolArgs): CardPlan {
    const lead = o.leads.get(str(args.lead_id, 60));
    const subject = str(args.subject, LIMITS.subject);
    const body = str(args.body, LIMITS.body);
    // In a conversation that already began, this is the subject it will really have.
    const kept = lead?.lastOutboundAt && lead.subject ? threadSubject(lead.subject) : null;
    let blocked = "";
    if (!lead) blocked = "That lead doesn't exist.";
    else if (lead.blocked) blocked = `${lead.email} is on your do-not-contact list.`;
    else if (lead.status === "stopped" || lead.status === "not_interested") blocked = `This lead is ${STATUS_WORDS[lead.status]}.`;
    else if (lead.openDraft) blocked = "There is already an email waiting for this lead.";
    else if (!subject && !lead.subject) blocked = "The email needs a subject.";
    if (!blocked && !body) blocked = "The email is empty.";
    return {
      title: "Draft an email",
      summary: lead ? `Email to ${lead.email}. You approve it again before it is sent.` : "Email to an unknown lead.",
      fields: [
        { name: "lead_id", label: "Lead id", type: "text", value: lead?.id ?? "", readonly: true },
        { name: "to", label: "To", type: "text", value: lead?.email ?? "", readonly: true },
        { name: "subject", label: "Subject", type: "text", value: kept ?? (subject || lead?.subject || ""), ...(kept ? { readonly: true } : {}) },
        { name: "body", label: "Email", type: "textarea", value: body },
      ],
      approveLabel: "Save draft",
      warnings: [],
      blocked,
    };
  }

  function executeEmail(args: ToolArgs): string {
    const draft = o.drafts.create({ leadId: str(args.lead_id, 60), subject: str(args.subject, LIMITS.subject), body: str(args.body, LIMITS.body) });
    return `The email to ${draft.to} is saved and waits for your approval.`;
  }

  // ── New send time ─────────────────────────────────────────────────────

  function planReschedule(args: ToolArgs): CardPlan {
    let blocked = "";
    const given = str(args.send_at, 200);
    let moment: Date | null = null;
    let when = "";
    try {
      if (parseWhen(given)) moment = newSendTime(given, now());
      when = moment ? toInput(moment) : "";
    } catch (err) {
      blocked = (err as Error).message;
      when = given;
    }
    const rows = idsOf(args.draft_ids)
      .slice(0, MAX_ROWS_PER_CARD)
      .map((id) => {
        const d = o.drafts.get(id);
        if (!d) return row(id, { to: id, subject: "", when: "" }, { ok: false, note: "No such email" });
        const cells = { to: d.to, subject: d.subject, when: toInput(new Date(d.sendAt)).replace("T", " ") };
        return d.status === "pending" || d.status === "approved" ? row(id, cells) : row(id, cells, { ok: false, note: `Can't move: ${d.status}` });
      });
    const ready = rows.filter((r) => r.include).length;
    if (!ready) blocked ||= "None of these emails can be moved.";
    return {
      title: "Change the send time",
      summary: `${counted(ready, "email")} ${blocked ? "waiting for a usable time" : moment ? `not before ${when.replace("T", " ")}` : "as soon as possible"}.`,
      fields: [
        {
          name: "draft_ids",
          label: "Emails",
          type: "items",
          value: rows,
          columns: [
            { key: "to", label: "To" },
            { key: "subject", label: "Subject" },
            { key: "when", label: "Now set for" },
          ],
        },
        { name: "send_at", label: "New time", type: "datetime", value: when, help: "Empty = as soon as possible" },
      ],
      approveLabel: `Move ${counted(ready, "email")}`,
      warnings: leftOut(args.draft_ids),
      blocked,
    };
  }

  function executeReschedule(args: ToolArgs) {
    const items = idsOf(args.draft_ids).map((id) => ({ id, revision: o.drafts.get(id)?.revision ?? 0 }));
    const results = o.drafts.reschedule(items, str(args.send_at, 40));
    const moved = results.filter((r) => r.ok).length;
    const problems = results.filter((r) => !r.ok).map((r) => r.error);
    if (!moved) throw new UserError(`No email was moved. ${[...new Set(problems)].join(" ")}`.trim());
    const why = problems.length ? ` Not moved: ${[...new Set(problems)].join(" ")}` : "";
    return { result: `Moved ${counted(moved, "email")}.${why}`, partly: problems.length > 0 };
  }

  // ── Stop / resume ─────────────────────────────────────────────────────

  function leadsPlan(args: ToolArgs, verb: "stop" | "resume"): CardPlan {
    const allowed: LeadStatus[] = verb === "stop" ? STOPPABLE : ["stopped"];
    const rows = idsOf(args.lead_ids)
      .slice(0, MAX_ROWS_PER_CARD)
      .map((id) => {
        const lead = o.leads.get(id);
        if (!lead) return row(id, { email: id, name: "", status: "" }, { ok: false, note: "No such lead" });
        const cells = { email: lead.email, name: lead.name, status: STATUS_WORDS[lead.status] };
        return allowed.includes(lead.status) ? row(id, cells) : row(id, cells, { ok: false, note: `Can't ${verb}: ${cells.status}` });
      });
    const ready = rows.filter((r) => r.include).length;
    return {
      title: verb === "stop" ? "Stop emailing these leads" : "Resume emailing these leads",
      summary: verb === "stop" ? `${plural(ready)} get no more emails.` : `${plural(ready)} can be emailed again.`,
      fields: [
        {
          name: "lead_ids",
          label: "Leads",
          type: "items",
          value: rows,
          columns: [
            { key: "email", label: "Email" },
            { key: "name", label: "Name" },
            { key: "status", label: "Now" },
          ],
        },
      ],
      approveLabel: `${verb === "stop" ? "Stop" : "Resume"} ${plural(ready)}`,
      warnings: leftOut(args.lead_ids),
      blocked: ready ? "" : verb === "stop" ? "None of these leads can be stopped." : "None of these leads are stopped.",
    };
  }

  /** Stops or resumes, and says which ones it could not. */
  function changed(verb: "stop" | "resume", ids: string[]) {
    const done = ids.filter((id) => o.leads[verb]([id]) === 1);
    const skipped = ids.filter((id) => !done.includes(id)).map((id) => o.leads.get(id)?.email ?? "a removed lead");
    const why = skipped.length ? ` Not ${verb === "stop" ? "stopped" : "resumed"}: ${skipped.slice(0, 10).join(", ")}.` : "";
    if (!done.length) throw new UserError(`No lead was ${verb === "stop" ? "stopped" : "resumed"}.${why}`);
    return { result: `${verb === "stop" ? "Stopped" : "Resumed"} ${plural(done.length)}.${why}`, partly: skipped.length > 0 };
  }

  // ── Meetings ──────────────────────────────────────────────────────────

  /**
   * The card of a booking or move shows everything that goes out; approving it is the one approval. A value that can't
   * be used stays as given and blocks. The texts name the time: when it is changed on the card, they are rewritten and
   * shown again before anything happens.
   */
  function planMeeting(args: ToolArgs, kind: "book" | "move"): ToolPlan {
    const meetingId = str(args.meeting_id, 60);
    const leadId = kind === "move" ? (o.meetings.leadOf(meetingId) ?? "") : str(args.lead_id, 60);
    const lead = o.leads.get(leadId);
    const accounts = o.accounts.list().filter((a) => a.status === "ok");
    const given = str(args.start, 200);
    const link = str(args.link, 2_000);
    const from = cleanEmail(args.from_account);
    const account = accounts.find((a) => a.email === from);
    let blocked = "";
    let when = given;
    let data: Prepared | null = null;
    try {
      const moment = parseWhen(given);
      if (moment) when = toInput(moment);
      if (!lead) throw new UserError(kind === "move" ? "That meeting doesn't exist." : "That lead doesn't exist.");
      if (from && !account) throw new UserError(`${from} isn't connected. Choose another account.`);
      data = o.meetings.prepare({ leadId, start: given, link, accountId: account?.id, ...(kind === "move" ? { meetingId } : {}) });
      if (kind === "book" && data.kind === "move") throw new UserError("They already have a meeting. Propose to move it instead.");
    } catch (err) {
      if (!(err instanceof UserError)) throw err;
      blocked = err.message;
    }

    // The texts on the card, or new ones.
    let subject = typeof args.subject === "string" ? args.subject : (data?.subject ?? "");
    let body = typeof args.body === "string" ? args.body : (data?.body ?? "");
    let noticeSubject = typeof args.notice_subject === "string" ? args.notice_subject : (data?.noticeSubject ?? "");
    let noticeBody = typeof args.notice_body === "string" ? args.notice_body : (data?.noticeBody ?? "");
    const writtenFor = str(args.time_in_text, 100);
    const time = data ? formatTime(data.start) : writtenFor;
    const shownCalendar = typeof args.calendar === "string" ? args.calendar : null;
    const calendar = data?.clash ? TAKEN : "";
    let replaceFields = false;
    if (data && writtenFor && writtenFor !== time) {
      const retimed = (s: string) => s.replaceAll(writtenFor, time);
      [subject, body, noticeSubject, noticeBody] = [subject, body, noticeSubject, noticeBody].map(retimed);
      blocked ||= "The texts now show the new time. Check them and approve again.";
      replaceFields = true;
    }
    if (data) {
      // A text that is missing is filled in. On a card the owner has seen, it is shown before anything happens.
      const seen = typeof args.body === "string";
      const filled = [subject, body, noticeSubject, noticeBody].some((t) => !t.trim());
      [subject, body, noticeSubject, noticeBody] = [
        subject.trim() ? subject : data.subject,
        body.trim() ? body : data.body,
        noticeSubject.trim() ? noticeSubject : data.noticeSubject,
        noticeBody.trim() ? noticeBody : data.noticeBody,
      ];
      if (seen && filled) {
        blocked ||= "Check the texts and approve again.";
        replaceFields = true;
      }
    }
    // A clash that was not on the card when it was approved is shown first.
    if (data?.clash && shownCalendar !== null && shownCalendar !== TAKEN) {
      blocked ||= "That time is taken. Approve again to use it anyway.";
      replaceFields = true;
    }

    const warnings: string[] = [];
    if (data?.clash) warnings.push("That time is already taken.");
    if (data && !data.linkExpected) warnings.push("No meeting link: the emails go out without one.");
    if (data?.note) warnings.push(data.note);

    const fields: CardField[] = [
      kind === "move"
        ? { name: "meeting_id", label: "Meeting id", type: "text", value: meetingId, readonly: true }
        : { name: "lead_id", label: "Lead id", type: "text", value: lead?.id ?? "", readonly: true },
      { name: "to", label: "To", type: "text", value: lead?.email ?? "", readonly: true },
      { name: "start", label: "When", type: "datetime", value: when },
      { name: "link", label: "Your own meeting link", type: "text", value: link, help: "Empty = the calendar's link" },
      {
        name: "from_account",
        label: "Send from",
        type: "select",
        value: from || data?.accountEmail || "",
        options: [
          ...accounts.map((a) => ({ value: a.email, label: a.email })),
          ...(from && !account ? [{ value: from, label: `${from} (not connected)` }] : []),
        ],
      },
      { name: "subject", label: "Subject", type: "text", value: subject, ...(data?.subjectFixed ? { readonly: true } : {}) },
      { name: "body", label: "Email to them", type: "textarea", value: body, help: "[Meeting link] is replaced by the link" },
      { name: "notice_subject", label: "Your notice: subject", type: "text", value: noticeSubject },
      { name: "notice_body", label: "Your notice", type: "textarea", value: noticeBody },
      { name: "time_in_text", label: "Texts written for", type: "text", value: time, readonly: true },
      { name: "calendar", label: "Calendar", type: "text", value: calendar, readonly: true },
    ];
    return {
      title: kind === "move" ? "Move a meeting" : "Book a meeting",
      summary: `${kind === "move" ? "New time" : "Meeting"} with ${lead?.email ?? "an unknown lead"}: one email to them and one to you.`,
      fields,
      approveLabel: kind === "move" ? "Move and send" : "Book and send",
      warnings,
      blocked,
      replaceFields,
    };
  }

  function executeMeeting(args: ToolArgs, kind: "book" | "move"): string {
    const meetingId = str(args.meeting_id, 60);
    const account = o.accounts.byEmail(cleanEmail(args.from_account));
    const data = o.meetings.prepare({
      leadId: kind === "move" ? (o.meetings.leadOf(meetingId) ?? "") : str(args.lead_id, 60),
      start: str(args.start, 40),
      link: str(args.link, 2_000),
      accountId: account?.id,
      ...(kind === "move" ? { meetingId } : {}),
    });
    const change = o.meetings.commit(
      {
        ...data,
        subject: data.subjectFixed ? data.subject : str(args.subject, LIMITS.subject),
        body: str(args.body, LIMITS.body),
        noticeSubject: str(args.notice_subject, LIMITS.subject),
        noticeBody: str(args.notice_body, LIMITS.body),
      },
      "agent",
    );
    o.meetings.accept(change.id, change.revision);
    // Starts once the card is stored (the run waits a moment).
    void o.meetings.run(change.id).catch((err) => console.error("[outreach] booking failed", err instanceof Error ? err.name : ""));
    return `Approved: ${kind === "move" ? "moving" : "booking"} it now. You see each part under the lead's meetings.`;
  }

  /** What the model gives: the texts are always GrowMos's, and a missing time is the first free one. */
  async function prepareMeeting(args: ToolArgs, kind: "book" | "move") {
    for (const key of ["subject", "body", "notice_subject", "notice_body", "time_in_text", "calendar", "link", "from_account"]) {
      if (key !== "link" || typeof args[key] !== "string") delete args[key];
    }
    const leadId = kind === "move" ? o.meetings.leadOf(str(args.meeting_id, 60)) : str(args.lead_id, 60);
    if (!leadId || !o.leads.get(leadId)) return;
    await o.meetings.refresh(leadId);
    if (!str(args.start, 200)) {
      const first = (await o.meetings.slots(leadId).catch(() => []))[0];
      if (first) args.start = toInput(new Date(first.start));
    }
  }

  const leadIds = z.object({ lead_ids: z.array(z.string()).describe("Lead ids from find_leads") });

  return [
    {
      name: "email_overview",
      label: "Outreach numbers",
      kind: "read",
      description:
        "Numbers for email outreach: leads by status, emails sent and replies in the last 7 days, emails waiting for approval, connected mail accounts.",
      inputSchema: z.object({}),
      run: () => ({ ...o.numbers(), connectedAccounts: o.accounts.list().filter((a) => a.status === "ok").map((a) => a.email) }),
    },
    {
      name: "find_leads",
      label: "Find leads",
      kind: "read",
      description:
        "Search the owner's own lead list (people already saved) by name, email, company or words about them, optionally by status. " +
        "It does not look on the web: use search_new_leads to find new companies. Returns ids to use in other tools.",
      inputSchema: z.object({
        query: z.string().nullable().describe("Words to look for, or null for all"),
        status: z.string().nullable().describe(`One of: ${Object.keys(STATUS_WORDS).join(", ")}. Or null`),
        limit: z.number().nullable().describe("At most 50, or null for 20"),
      }),
      run: (args) => {
        const status = str(args.status, 40) as LeadStatus;
        const found = o.leads.list({
          query: str(args.query, 200),
          status: Object.hasOwn(STATUS_WORDS, status) ? status : undefined,
          perPage: Math.max(1, Math.min(Number(args.limit) || 20, 50)),
        });
        return {
          total_matching: found.total,
          leads: found.leads.map((l) => ({
            id: l.id,
            email: l.email,
            name: l.name,
            company: l.company,
            status: STATUS_WORDS[l.status],
            about: l.description.slice(0, 160),
            last_activity: l.lastActivityAt ?? l.sendAt,
            email_waiting: l.openDraft ? l.openDraft.status : null,
          })),
        };
      },
    },
    {
      name: "pending_approvals",
      label: "Waiting emails",
      kind: "read",
      description: "Emails waiting for the owner's approval, and approved ones not sent yet, with their ids and send times.",
      inputSchema: z.object({}),
      run: () => {
        const open = o.drafts.list({ status: ["pending", "approved"] });
        return {
          waiting_for_approval: open.filter((d) => d.status === "pending").length,
          approved_not_sent: open.filter((d) => d.status === "approved").length,
          drafts: open.slice(0, 20).map((d) => ({
            draft_id: d.id,
            to: d.to,
            kind: d.kind,
            status: d.status,
            send_at: d.sendAt,
            subject: d.subject,
            their_message: (d.incoming?.body ?? "").slice(0, 200),
            draft: d.body.slice(0, 300),
          })),
        };
      },
    },
    {
      name: "search_new_leads",
      label: "Find new leads",
      kind: "propose",
      description:
        "Propose a web search for companies that are not on the list yet, with a published contact address. " +
        "The owner gets a card; the search only starts when they approve it, and it adds no lead.",
      inputSchema: z.object({
        who: z.string().describe("What kind of company or person to look for"),
        where: z.string().describe("Region, city or country. Ask the owner when they did not say"),
        count: z.number().nullable().describe("How many companies, 1 to 25, or null for 10"),
        wishes: z.string().nullable().describe("Anything else that matters, or null"),
      }),
      plan: planSearch,
      execute: executeSearch,
    },
    {
      name: "lead_search_results",
      label: "Search results",
      kind: "read",
      description:
        "What the last web searches for new leads found, with ids of the results. " +
        "Results in state 'ready' can be proposed with propose_add_leads (candidate_ids).",
      inputSchema: z.object({
        search_id: z.string().nullable().describe("One search, or null for the last three"),
        ready_only: z.boolean().nullable().describe("true: only results that can be added"),
      }),
      run: (args) => ({
        searches: o.finder
          .list()
          .filter((s) => !str(args.search_id, 60) || s.id === str(args.search_id, 60))
          .slice(0, 3)
          .map((s) => ({
            id: s.id,
            who: s.who,
            where: s.where,
            status: s.status,
            note: s.error,
            results: o.finder.candidates(s.id).filter((c) => args.ready_only !== true || c.state === "ready").map((c) => ({
              id: c.id,
              state: c.state,
              company: c.company,
              contact: c.contact,
              role: c.role,
              email: c.email,
              general_mailbox: c.generalAddress,
              ai_reason: c.reason,
              published_on: c.proofUrl,
              note: c.note,
            })),
          })),
      }),
    },
    {
      name: "propose_add_leads",
      label: "Add leads",
      kind: "propose",
      description: "Propose adding new leads. The owner gets a card to edit and approve; nothing happens before that. No email is written for them by itself.",
      inputSchema: z.object({
        leads: z
          .array(
            z.object({
              email: z.string(),
              name: z.string().nullable(),
              company: z.string().nullable(),
              description: z.string().describe("Who they are and what to offer them"),
            }),
          )
          .describe("The people to add; empty when they are all results of a search"),
        candidate_ids: z.array(z.string()).nullable().describe("Ids from lead_search_results to add as found, or null"),
        send_at: z.string().nullable().describe("Local time 'YYYY-MM-DD HH:MM', or null for as soon as approved"),
        attachments: z.array(z.string()).nullable().describe("File names from the owner's GrowMos folder, or null"),
        from_account: z.string().nullable().describe("Sending address, one of the connected accounts, or null"),
      }),
      prepare: async (args) => {
        for (const id of list(args.candidate_ids).slice(0, MAX_ROWS_PER_CARD)) await o.finder.recheckMail(str(id, 60));
      },
      plan: planAdd,
      execute: executeAdd,
    },
    {
      name: "propose_email",
      label: "Draft an email",
      kind: "propose",
      description: "Propose an email to an existing lead. The owner approves the card, then approves the email before it is sent.",
      inputSchema: z.object({
        lead_id: z.string().describe("A lead id from find_leads"),
        subject: z.string().nullable().describe("Subject line; null to stay in the existing conversation"),
        body: z.string().describe("The full email text"),
      }),
      plan: planEmail,
      execute: executeEmail,
    },
    {
      name: "propose_reschedule",
      label: "Change send times",
      kind: "propose",
      description: "Propose a new send time for emails that are not sent yet. The owner approves a card; the email text does not change.",
      inputSchema: z.object({
        draft_ids: z.array(z.string()).describe("Email ids from pending_approvals"),
        send_at: z.string().nullable().describe("Local time 'YYYY-MM-DD HH:MM', or null for as soon as possible"),
      }),
      plan: planReschedule,
      execute: executeReschedule,
    },
    {
      name: "propose_stop_leads",
      label: "Stop leads",
      kind: "propose",
      description: "Propose stopping all emails to some leads. The owner approves a card.",
      inputSchema: leadIds,
      plan: (args) => leadsPlan(args, "stop"),
      execute: (args) => changed("stop", idsOf(args.lead_ids)),
    },
    {
      name: "propose_resume_leads",
      label: "Resume leads",
      kind: "propose",
      description: "Propose resuming stopped leads. The owner approves a card.",
      inputSchema: leadIds,
      plan: (args) => leadsPlan(args, "resume"),
      execute: (args) => changed("resume", idsOf(args.lead_ids)),
    },
    {
      name: "free_slots",
      label: "Free times",
      kind: "read",
      description: "Free meeting times in the owner's working hours (from their calendar when one is connected), and a lead's coming meeting.",
      inputSchema: z.object({ lead_id: z.string().nullable().describe("A lead id from find_leads, or null") }),
      run: async (args) => {
        const leadId = str(args.lead_id, 60);
        const meeting = leadId ? o.meetings.comingFor(leadId) : null;
        const slots = await o.meetings.slots(leadId || undefined);
        const local = (iso: string) => toInput(new Date(iso)).replace("T", " ");
        return {
          meetings_handled_by: o.meetings.settings().mode,
          coming_meeting: meeting ? { meeting_id: meeting.id, time: local(meeting.start) } : null,
          free: slots.slice(0, 20).map((s) => local(s.start)),
        };
      },
    },
    {
      name: "propose_meeting",
      label: "Book a meeting",
      kind: "propose",
      description:
        "Propose booking a meeting with a lead. The owner gets one card with the time and both emails; nothing is booked or sent before they approve it.",
      inputSchema: z.object({
        lead_id: z.string().describe("A lead id from find_leads"),
        start: z.string().nullable().describe("Local time 'YYYY-MM-DD HH:MM', or null for the first free time"),
        link: z.string().nullable().describe("A meeting link the owner gave (https), or null"),
      }),
      prepare: (args) => prepareMeeting(args, "book"),
      plan: (args) => planMeeting(args, "book"),
      execute: (args) => executeMeeting(args, "book"),
    },
    {
      name: "propose_move_meeting",
      label: "Move a meeting",
      kind: "propose",
      description: "Propose a new time for a booked meeting. The owner approves one card; both sides get one email.",
      inputSchema: z.object({
        meeting_id: z.string().describe("The meeting_id from free_slots"),
        start: z.string().nullable().describe("New local time 'YYYY-MM-DD HH:MM', or null for the first free time"),
        link: z.string().nullable().describe("A new meeting link the owner gave (https), or null"),
      }),
      prepare: (args) => prepareMeeting(args, "move"),
      plan: (args) => planMeeting(args, "move"),
      execute: (args) => executeMeeting(args, "move"),
    },
  ];
}
