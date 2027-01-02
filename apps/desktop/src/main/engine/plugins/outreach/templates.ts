import { randomUUID } from "node:crypto";
import { PERSONAL_LINE, TEMPLATE_FIELDS, templateGaps, templateTokens, type EmailTemplate, type EmailTemplateInput, type TemplateUse } from "@growmos/shared";
import { tx } from "../../db";
import { UserError } from "../../knowledge";
import { LIMITS, text, type OutreachContext } from "./common";

type TemplateRow = { id: string; name: string; subject: string; body: string; updated_at: string };

const MAX_NAME = 60;
/** Leaves room for what is filled in. */
const MAX_BODY = 10_000;
const ADDED = "outreach_templates_added";

const SIGN = "Best regards,\n{my name}";
/** Added once. They hold no facts: what only the owner knows is a gap, and one with a gap can't be used. */
const READY_MADE: TemplateUse[] = [
  {
    name: "Introduction",
    subject: "A question for {company}",
    body: `Hi {name},\n\n{personal line}\n\nI'm {my name} from [your company]. We help [who you help] with [what you do].\n\nWould a short call be useful?\n\n${SIGN}`,
  },
  {
    name: "Special offer",
    subject: "An offer for {company}",
    body: `Hi {name},\n\n{personal line}\n\nUntil [end date] you can get [your offer] for [your price].\n\nShall I send you the details?\n\n${SIGN}`,
  },
  {
    name: "Meeting request",
    subject: "A short call about {company}?",
    body: `Hi {name},\n\n{personal line}\n\nI'd like to show you [what you want to show]. It takes about [how long].\n\nWould [day and time] work for you?\n\n${SIGN}`,
  },
  {
    name: "Reconnect",
    subject: "Good to be in touch again",
    body: `Hi {name},\n\nWe know each other from [where you met].\n\n{personal line}\n\nSince then, [what is new].\n\nWould you like to catch up?\n\n${SIGN}`,
  },
];

const toTemplate = (r: TemplateRow): EmailTemplate => ({
  id: r.id,
  name: r.name,
  subject: r.subject,
  body: r.body,
  gaps: templateGaps(r.subject, r.body),
  updatedAt: r.updated_at,
});

/** A template's texts, checked. Gaps may stay open. */
export function cleanTemplate(input: Partial<TemplateUse> | null | undefined): TemplateUse {
  const name = text(input?.name, MAX_NAME + 1).replace(/\s+/g, " ");
  const subject = text(input?.subject, LIMITS.subject).replace(/\s+/g, " ");
  const body = text(input?.body, MAX_BODY + 1);
  if (!name) throw new UserError("The template needs a name.");
  if (name.length > MAX_NAME) throw new UserError("Use a shorter name.");
  if (!subject) throw new UserError("The template needs a subject.");
  if (!body) throw new UserError("The template is empty.");
  if (body.length > MAX_BODY) throw new UserError("The template is too long.");
  const unknown = [...templateTokens(subject), ...templateTokens(body)].find((t) => t.kind === "unknown");
  if (unknown) throw new UserError(`{${unknown.text}} can't be filled in. Use ${TEMPLATE_FIELDS.map((f) => `{${f}}`).join(", ")}.`);
  const personal = (s: string) => templateTokens(s).filter((t) => t.kind === "field" && t.text === "personal line").length;
  if (personal(subject)) throw new UserError(`${PERSONAL_LINE} belongs in the text, not in the subject.`);
  if (personal(body) > 1) throw new UserError(`Use ${PERSONAL_LINE} only once.`);
  return { name, subject, body };
}

/** The same, and nothing left to fill in: what emails can be written with. */
export function readyTemplate(input: Partial<TemplateUse> | null | undefined): TemplateUse {
  const template = cleanTemplate(input);
  const [gap] = templateGaps(template.subject, template.body);
  if (gap) throw new UserError(`Fill in [${gap}] first.`);
  return template;
}

/** The owner's email templates. */
export class Templates {
  constructor(private ctx: OutreachContext) {}

  list(): EmailTemplate[] {
    this.addReadyMade();
    return (this.ctx.db.prepare("SELECT * FROM email_templates ORDER BY created_at, rowid").all() as TemplateRow[]).map(toTemplate);
  }

  save(input: EmailTemplateInput): EmailTemplate {
    this.addReadyMade();
    const { db } = this.ctx;
    const { name, subject, body } = cleanTemplate(input);
    const id = input.id ?? randomUUID();
    const same = this.list().find((t) => t.id !== id && t.name.toLowerCase() === name.toLowerCase());
    if (same) throw new UserError(`There is already a template called ${same.name}.`);
    const at = this.ctx.now().toISOString();
    if (input.id) {
      const done = db.prepare("UPDATE email_templates SET name = ?, subject = ?, body = ?, updated_at = ? WHERE id = ?").run(name, subject, body, at, id).changes;
      if (!done) throw new UserError("This template was deleted.");
    } else this.insert(id, { name, subject, body }, at);
    this.ctx.changed();
    return toTemplate(db.prepare("SELECT * FROM email_templates WHERE id = ?").get(id) as TemplateRow);
  }

  remove(id: string) {
    this.ctx.db.prepare("DELETE FROM email_templates WHERE id = ?").run(id);
    this.ctx.changed();
  }

  private insert(id: string, t: TemplateUse, at: string) {
    this.ctx.db
      .prepare("INSERT INTO email_templates (id, name, subject, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, t.name, t.subject, t.body, at, at);
  }

  /** Once per database: a deleted one doesn't come back. */
  private addReadyMade() {
    const { db } = this.ctx;
    if (db.prepare("SELECT 1 FROM meta WHERE key = ?").get(ADDED)) return;
    const at = this.ctx.now().toISOString();
    tx(db, () => {
      for (const t of READY_MADE) this.insert(randomUUID(), t, at);
      db.prepare("INSERT INTO meta (key, value) VALUES (?, '1')").run(ADDED);
    });
  }
}
