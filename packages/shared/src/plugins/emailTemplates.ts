/**
 * Email templates of the Outreach plugin: the fields in their text, and what the email for one lead becomes. Used by the
 * engine to write and by the screens to preview, so both always show the same.
 */

export type EmailTemplate = {
  id: string;
  name: string;
  subject: string;
  body: string;
  /** What the owner still has to fill in, "[your offer]" without the brackets. Not usable while there are any. */
  gaps: string[];
  updatedAt: string;
};

export type EmailTemplateInput = { id?: string; name: string; subject: string; body: string };

/** The template as it is on screen: changes typed for this one time are used without being saved. */
export type TemplateUse = { name: string; subject: string; body: string };

/** What the AI should draft; `subject` and `body` are what is on screen now. */
export type TemplateHelpInput = { wish: string; subject?: string; body?: string };

/** "{name}" and "{company}" come from the lead, "{my name}" from the mailbox, "{personal line}" from the AI. */
export const TEMPLATE_FIELDS = ["name", "company", "personal line", "my name"] as const;
export type TemplateField = (typeof TEMPLATE_FIELDS)[number];
export const PERSONAL_LINE = "{personal line}";

export type TemplateToken = { kind: "text" | "gap" | "unknown"; text: string } | { kind: "field"; text: TemplateField };

const TOKEN = /\{([^{}\n]{0,60})\}|\[([^[\]\n]{1,60})\]/g;

/** Splits a text into plain text, fields, gaps ("[your offer]") and braces that are no field. */
export function templateTokens(s: string): TemplateToken[] {
  const out: TemplateToken[] = [];
  let at = 0;
  const plain = (to: number) => to > at && out.push({ kind: "text", text: s.slice(at, to) });
  for (const m of s.matchAll(TOKEN)) {
    // "[2027]" is text, not something to fill in.
    if (m[2] !== undefined && !/\p{L}/u.test(m[2])) continue;
    plain(m.index);
    if (m[2] !== undefined) out.push({ kind: "gap", text: m[2].trim() });
    else {
      const name = m[1].toLowerCase().replace(/[\s_-]+/g, " ").trim();
      const field = TEMPLATE_FIELDS.find((f) => f === name);
      out.push(field ? { kind: "field", text: field } : { kind: "unknown", text: m[1] });
    }
    at = m.index + m[0].length;
  }
  plain(s.length);
  return out;
}

/** What is still to fill in, each once. */
export const templateGaps = (...texts: string[]): string[] => [
  ...new Set(texts.flatMap((t) => templateTokens(t).flatMap((x) => (x.kind === "gap" ? [x.text] : [])))),
];

export type FillValues = { name: string; company: string; myName: string };
/** `value` came from the lead or mailbox, `ai` is the personal line, `missing` names what isn't known. */
export type FilledPart = { kind: "text" | "value" | "ai" | "missing" | "gap"; text: string };
/** `reword`: something in it is missing, so the AI writes this one line again without it. */
export type FilledLine = { parts: FilledPart[]; reword: boolean };

/** Greetings that read well without a name. */
const GREETING = /^\s*(hi|hello|hey|hallo|hola|hej|ciao|salut|bonjour)\s+$/i;

/** One template text for one lead, line by line. Everything that isn't a field stays exactly as written. */
export function fillTemplate(s: string, values: FillValues): FilledLine[] {
  const known: Record<TemplateField, string> = { name: values.name.trim(), company: values.company.trim(), "my name": values.myName.trim(), "personal line": "" };
  return s.split("\n").flatMap((line): FilledLine[] => {
    const tokens = templateTokens(line);
    // A signature without a name: no line at all.
    const filled = tokens.filter((t) => t.kind !== "text" || t.text.trim());
    if (!known["my name"] && filled.length > 0 && filled.every((t) => t.kind === "field" && t.text === "my name")) return [];
    const [hello, who, end] = tokens;
    if (!known.name && tokens.length <= 3 && hello?.kind === "text" && GREETING.test(hello.text) && who?.kind === "field" && who.text === "name") {
      if (!end || (end.kind === "text" && /^\s*[,!.:]?\s*$/.test(end.text))) {
        return [{ parts: [{ kind: "text", text: hello.text.trimEnd() + (end?.text.trim() ?? "") }], reword: false }];
      }
    }
    const parts = tokens.map((t): FilledPart => {
      if (t.kind === "text") return { kind: "text", text: t.text };
      if (t.kind !== "field") return { kind: "gap", text: t.text };
      if (t.text === "personal line") return { kind: "ai", text: PERSONAL_LINE };
      return known[t.text] ? { kind: "value", text: known[t.text] } : { kind: "missing", text: t.text };
    });
    return [{ parts, reword: parts.some((p) => p.kind === "missing") }];
  });
}
