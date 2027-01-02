import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import { readSheet } from "read-excel-file/node";
import type { LeadImportPreview, LeadImportResult, LeadImportRow } from "@growmos/shared";
import { UserError } from "../../knowledge";
import type { MailAccounts } from "./accounts";
import { tx } from "../../db";
import { checkYear, cleanEmail, EMAIL_PATTERN, isBlocked, LIMITS, parseWhen, text, type OutreachContext } from "./common";
import type { Drafts } from "./drafts";
import type { Leads } from "./leads";
import { boundedXlsx } from "./xlsx";

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_ROWS = 2_000;
const COLUMNS = ["to", "name", "company", "description", "send_time", "from", "subject", "body"];
/** Other names people give the columns with their own first email ("First mail" reads as first_mail). */
const ALSO: Record<string, string> = Object.fromEntries([
  ...["email_subject", "mail_subject", "subject_line"].map((n) => [n, "subject"]),
  ...["email_body", "mail_body", "first_email", "first_mail", "email_text", "mail_text", "message"].map((n) => [n, "body"]),
]);
const columnOf = (header: unknown) => {
  const name = String(header ?? "").trim().toLowerCase();
  const plain = name.replace(/[\s_-]+/g, "_");
  return ALSO[plain] ?? (COLUMNS.includes(plain) ? plain : name);
};

/** CSV text to rows. Quoted values may hold the separator, quotes ("") and line breaks. */
export function parseCsv(input: string): string[][] {
  const s = input.replace(/^\uFEFF/, "");
  // The separator that appears most in the header line.
  const head = s.split(/\r?\n/, 1)[0];
  const sep = [",", ";", "\t"].map((c) => [c, head.split(c).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c !== '"') value += c;
      else if (s[i + 1] === '"') (value += '"'), i++;
      else quoted = false;
    } else if (c === '"' && value === "") quoted = true;
    else if (c === sep) (row.push(value), (value = ""));
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(value);
      rows.push(row);
      row = [];
      value = "";
    } else value += c;
  }
  if (quoted) throw new UserError("This CSV file has a quote that is never closed.");
  if (value !== "" || row.length) rows.push([...row, value]);
  return rows;
}

/** UTF-8 (or UTF-16 with its mark); a file Excel saved in the old Windows encoding is read as that. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

async function readRows(file: string): Promise<unknown[][]> {
  const type = extname(file).toLowerCase();
  if (type !== ".xlsx" && type !== ".csv") throw new UserError("Choose an .xlsx or .csv file.");
  let size: number;
  try {
    size = (await stat(file)).size;
  } catch {
    throw new UserError("That file couldn't be opened.");
  }
  if (size > MAX_FILE_BYTES) throw new UserError("That file is too big (at most 5 MB).");
  try {
    if (type === ".csv") return parseCsv(decodeText(await readFile(file)));
    return (await readSheet(boundedXlsx(await readFile(file)))) as unknown[][];
  } catch (err) {
    if (err instanceof UserError) throw err;
    console.error("[import] reading failed", err instanceof Error ? err.message : err);
    throw new UserError("That file couldn't be read. If it is open in Excel, close it and try again.");
  }
}

/** Excel dates have no time zone: they arrive as that wall-clock time in UTC, and mean local time. */
function sendTime(value: unknown): Date | null {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new UserError("This Excel date can't be read. Type it as YYYY-MM-DD HH:MM.");
    // Rounded to the minute: Excel stores fractions of a day.
    const d = new Date(Math.round(value.getTime() / 60_000) * 60_000);
    const local = new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes());
    return checkYear(local, String(d.getUTCFullYear()));
  }
  return parseWhen(value == null ? "" : String(value));
}

/** Two steps: preview reads and checks the file; commit adds the ticked rows of that preview. */
export class LeadImport {
  private previews = new Map<string, LeadImportRow[]>();

  constructor(
    private ctx: OutreachContext,
    private accounts: MailAccounts,
    private leads: Leads,
    private drafts: Drafts,
  ) {}

  async preview(file: string): Promise<LeadImportPreview> {
    const raw = await readRows(file);
    const headers = (raw[0] ?? []).map(columnOf);
    // With the email already written, nobody has to describe the person for the AI.
    const required = headers.includes("body") ? ["to"] : ["to", "description"];
    const missing = required.filter((c) => !headers.includes(c));
    if (missing.length) throw new UserError(`The first row is missing the column ${missing.map((m) => `"${m}"`).join(" and ")}.`);
    const data = raw
      .slice(1)
      .map((values, i) => ({ values, row: i + 2 }))
      .filter((r) => r.values.some((v) => v !== null && v !== undefined && String(v).trim() !== ""));
    if (!data.length) throw new UserError("The file has no rows under the header.");
    if (data.length > MAX_ROWS) throw new UserError(`The file has too many rows (at most ${MAX_ROWS.toLocaleString("en-US")}).`);

    const seen = new Set<string>();
    const rows = data.map(({ values, row }): LeadImportRow => {
      const cell = (name: string) => values[headers.indexOf(name)];
      const str = (name: string, max: number) => text(String(cell(name) ?? ""), max);
      const email = cleanEmail(String(cell("to") ?? ""));
      const out: LeadImportRow = {
        row,
        email,
        name: str("name", LIMITS.name),
        company: str("company", LIMITS.company),
        description: str("description", LIMITS.description),
        sendAt: null,
        from: cleanEmail(String(cell("from") ?? "")),
        subject: str("subject", LIMITS.subject).replace(/\s+/g, " "),
        body: str("body", LIMITS.body),
        problem: null,
        duplicate: null,
      };
      try {
        out.sendAt = sendTime(cell("send_time"))?.toISOString() ?? null;
      } catch (err) {
        out.problem = (err as Error).message;
      }
      if (!EMAIL_PATTERN.test(email)) out.problem = "Not a valid email address";
      else if (isBlocked(this.ctx.db, email)) out.problem = "On your do-not-contact list";
      else if (seen.has(email)) out.problem = "Listed twice in the file";
      else if (!out.description && !out.body) out.problem = "The description is empty";
      // Never cut off silently: it would go out like that.
      else if (String(cell("body") ?? "").trim().length > LIMITS.body) out.problem = `The email is too long (at most ${LIMITS.body.toLocaleString("en-US")} characters)`;
      else if (out.from && !this.accounts.byEmail(out.from)) out.problem = `${out.from} isn't a connected account`;
      else if (!out.problem && this.leads.lastStatus(email)) out.duplicate = "Already a lead";
      seen.add(email);
      return out;
    });

    const token = randomUUID();
    this.previews.clear(); // one import at a time
    this.previews.set(token, rows);
    const extra = headers.filter((h) => h && !COLUMNS.includes(h));
    return {
      token,
      fileName: basename(file),
      rows,
      warnings: [
        ...(extra.length ? [`These columns are not used: ${extra.join(", ")}`] : []),
        ...(rows.some((r) => r.subject && !r.body) ? ["A subject without an email text is not used"] : []),
      ],
    };
  }

  /**
   * Adds the ticked rows together: an unexpected error adds none, and the preview can be used again. A row with its own
   * email gets that text, unchanged, as the draft to approve. `subject` is for those that have none.
   */
  commit(token: string, picked: number[], subject?: string): LeadImportResult {
    const rows = this.previews.get(token);
    if (!rows) throw new UserError("Choose the file again.");
    const wanted = new Set(picked);
    const ticked = rows.filter((r) => wanted.has(r.row));
    const shared = text(subject, LIMITS.subject).replace(/\s+/g, " ");
    if (!shared && ticked.some((r) => !r.problem && r.body && !r.subject)) throw new UserError("Enter a subject for the emails without one.");
    const result: LeadImportResult = { added: 0, emails: 0, skipped: [] };
    const added: string[] = [];
    tx(this.ctx.db, () => {
      for (const r of ticked) {
        try {
          if (r.problem) throw new UserError(r.problem);
          const title = r.subject || shared;
          // The lead and its email, or neither.
          const id = tx(this.ctx.db, () => {
            const leadId = this.leads.insert({
              email: r.email,
              name: r.name,
              company: r.company,
              description: r.description || title,
              sendAt: r.sendAt ?? undefined,
              accountId: r.from ? this.accounts.byEmail(r.from)?.id : undefined,
              again: r.duplicate !== null,
              createdBy: "import",
            });
            if (r.body) this.drafts.insert({ leadId, kind: "first", subject: title, body: r.body });
            return leadId;
          });
          added.push(id);
          if (r.body) result.emails++;
        } catch (err) {
          if (!(err instanceof UserError)) throw err;
          result.skipped.push({ row: r.row, reason: err.message });
        }
      }
    });
    this.previews.delete(token);
    result.added = added.length;
    for (const id of added) this.leads.needsEmail(id);
    if (added.length) this.ctx.changed();
    return result;
  }
}
