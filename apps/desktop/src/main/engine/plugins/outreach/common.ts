import { statSync } from "node:fs";
import { resolve, sep } from "node:path";
import type { MailProviderId } from "@growmos/shared";
import type { Db } from "../../db";
import { UserError } from "../../knowledge";

/**
 * One plain address: no spaces, control characters, quotes or brackets (an apostrophe inside the name is fine, as in
 * o'brien), and no dot at the start, at the end, next to the @ or twice in a row.
 */
export const EMAIL_PATTERN =
  /^(?![.'])(?!.*\.\.)[^@\s\p{Cc}<>()[\]{},;:"“”‘’]+(?<![.'])@(?!\.)[^@\s\p{Cc}<>()[\]{},;:"'“”‘’]+\.[^@\s\p{Cc}<>()[\]{},;:"'“”‘’.]+$/u;

/**
 * The one way an address is stored and compared: look-alike forms (full-width letters) unified, invisible characters
 * removed, trimmed, lower case. So a copied address can't slip past the do-not-contact list.
 */
export const cleanEmail = (v: unknown) =>
  typeof v === "string"
    ? v
        .normalize("NFKC")
        .replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu, "")
        .trim()
        .toLowerCase()
    : "";

export const DEFAULT_DAILY_LIMITS: Record<MailProviderId, number> = { gmail: 400, outlook: 250, yahoo: 400, zoho: 250, imap: 200 };

export const LIMITS = { name: 200, company: 200, description: 4_000, subject: 300, body: 20_000, attachments: 10 };

export const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\r\n/g, "\n").trim().slice(0, max).trim() : "");

/** What the outreach modules share: the database, the clock, and where attached files live. */
export type OutreachContext = {
  db: Db;
  now: () => Date;
  /** Milliseconds that only go forward, for pauses: unaffected by the PC clock being changed. */
  elapsed: () => number;
  /** Documents\GrowMos. */
  filesFolder: string;
  changed: () => void;
};

/** Nothing is queued or sent while the Outreach plugin is off or its agent archived. */
export function outreachActive(db: Db): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM plugin_agents p JOIN agents a ON a.id = p.agent_id WHERE p.plugin_id = 'outreach' AND a.status = 'active'").get(),
  );
}

export function isBlocked(db: Db, email: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM do_not_contact WHERE email = ?").get(cleanEmail(email)));
}

/** A booking or move of this lead is approved and its emails are not queued yet: nothing else is written or sent. */
export const meetingUnderWay = (db: Db, leadId: string): boolean =>
  Boolean(db.prepare("SELECT 1 FROM meeting_changes WHERE lead_id = ? AND status = 'approved' AND lead_draft_id IS NULL").get(leadId));

/**
 * Why a meeting's email no longer fits its meeting, or null. `again`: it is about to be tried once more (failed, skipped,
 * unsure), which also needs the meeting to be ahead.
 */
export function meetingEmailProblem(db: Db, draft: { meeting_change_id: string | null }, now: Date, again: "again" | "approve"): string | null {
  if (!draft.meeting_change_id) return null;
  const c = db
    .prepare(
      `SELECT c.start_at, c.meeting_id, c.decided_at, c.rowid AS n, m.status, m.start_at AS at
       FROM meeting_changes c LEFT JOIN meetings m ON m.id = c.meeting_id WHERE c.id = ?`,
    )
    .get(draft.meeting_change_id) as
    | { start_at: string; meeting_id: string | null; decided_at: string; n: number; status: string | null; at: string | null }
    | undefined;
  if (!c || c.status !== "booked") return "That meeting is not there any more.";
  const newer = db
    .prepare("SELECT 1 FROM meeting_changes WHERE meeting_id = ? AND status = 'approved' AND (decided_at > ? OR (decided_at = ? AND rowid > ?))")
    .get(c.meeting_id, c.decided_at, c.decided_at, c.n);
  if (newer || c.at !== c.start_at) return "The meeting changed since this email was written.";
  if (again === "again" && Date.parse(c.start_at) <= now.getTime()) return "The meeting time has passed.";
  return null;
}

export const localMidnight = (now: Date) => new Date(now.getFullYear(), now.getMonth(), now.getDate());

/**
 * A real local date and time, or null (31 February is refused). A time the clock skips in spring lands one hour
 * later; a time that happens twice in autumn means the first one.
 */
function local(y: number, mo: number, d: number, h: number, mi: number): Date | null {
  const out = new Date(y, mo - 1, d, h, mi);
  const same = out.getFullYear() === y && out.getMonth() === mo - 1 && out.getDate() === d && h < 24 && mi < 60;
  return same ? out : null;
}

/** Dates outside these years are typing or spreadsheet mistakes. */
export function checkYear(d: Date, shown: string): Date {
  const year = d.getFullYear();
  if (year < 2000 || year > 2100) throw new UserError(`"${shown}" isn't a date I can use. Choose a year from 2000 to 2100.`);
  return d;
}

/**
 * "" (or "now") = null. Otherwise "YYYY-MM-DD HH:MM" (local), dd/mm/yyyy HH:MM, dd-mm-yyyy HH:MM, mm/dd/yyyy HH:MM
 * or an ISO time with a zone. Throws UserError for anything else.
 */
export function parseWhen(value: unknown): Date | null {
  const s = typeof value === "string" ? value.trim() : "";
  if (!s || /^(now|asap)$/i.test(s)) return null;
  const bad = () => new UserError(`"${s.slice(0, 40)}" isn't a date I can read. Use YYYY-MM-DD HH:MM.`);
  if (/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)$/.test(s)) {
    const d = new Date(s.replace(" ", "T"));
    if (Number.isNaN(d.getTime())) throw bad();
    return checkYear(d, s.slice(0, 40));
  }
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d\d)(?::\d\d(?:\.\d+)?)?)?$/.exec(s);
  if (m) {
    const d = local(+m[1], +m[2], +m[3], +(m[4] ?? 0), +(m[5] ?? 0));
    if (d) return checkYear(d, s.slice(0, 40));
    throw bad();
  }
  m = /^(\d{1,2})([/-])(\d{1,2})\2(\d{4})(?: (\d{1,2}):(\d\d))?$/.exec(s);
  if (m) {
    const h = +(m[5] ?? 0);
    const mi = +(m[6] ?? 0);
    // Day first; month first only when day first is impossible and it uses slashes.
    const d = local(+m[4], +m[3], +m[1], h, mi) ?? (m[2] === "/" ? local(+m[4], +m[1], +m[3], h, mi) : null);
    if (d) return checkYear(d, s.slice(0, 40));
  }
  throw bad();
}

/** A new send time chosen by the owner: "" = now; a time before this minute is refused. */
export function newSendTime(value: unknown, now: Date): Date {
  const when = parseWhen(value);
  if (!when) return now;
  if (when.getTime() < Math.floor(now.getTime() / 60_000) * 60_000) throw new UserError("That time has already passed. Choose a later one, or now.");
  return when;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** "YYYY-MM-DDTHH:MM" in local time, the value of a date-time input. */
export const toInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** The full path of an attached file. Only files inside the GrowMos files folder can be sent. */
export function attachmentPath(filesFolder: string, name: string): string {
  const root = resolve(filesFolder);
  const full = resolve(root, name);
  if (!full.startsWith(root.endsWith(sep) ? root : root + sep)) throw new UserError(`"${name}" isn't in your GrowMos files folder.`);
  return full;
}

/** Size and change time of each attached file; throws when one is missing. */
export function attachmentStamp(filesFolder: string, names: string[]): string {
  return JSON.stringify(
    names.map((name) => {
      const full = attachmentPath(filesFolder, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        throw new UserError(`The file "${name}" isn't in your GrowMos files folder.`);
      }
      if (!st.isFile()) throw new UserError(`"${name}" isn't a file.`);
      return [name, st.size, Math.round(st.mtimeMs)];
    }),
  );
}

/** Tidied attachment names, each one existing in the files folder. */
export function cleanAttachments(filesFolder: string, value: unknown): string[] {
  const parts = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[;,\n]/) : [];
  const names = [...new Set(parts.map((p) => String(p).trim()).filter(Boolean))];
  if (names.length > LIMITS.attachments) throw new UserError(`At most ${LIMITS.attachments} files can be attached.`);
  attachmentStamp(filesFolder, names);
  return names;
}

/** An address the owner sends from (or sent from): never a lead. */
export function isOwnAddress(db: Db, email: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM mail_accounts WHERE email = ?").get(email) ??
      db.prepare("SELECT 1 FROM meta WHERE key = ?").get(`outreach_removed:${email}`),
  );
}
