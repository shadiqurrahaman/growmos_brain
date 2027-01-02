import { Button, Field, Input, makeStyles, mergeClasses, Textarea, tokens } from "@fluentui/react-components";
import { Add16Regular, Sparkle16Regular } from "@fluentui/react-icons";
import { fillTemplate, TEMPLATE_FIELDS, templateGaps, type FilledLine, type FillValues, type TemplateField } from "@growmos/shared";
import { useRef } from "react";
import { useCardStyles } from "../../components/cardStyles";

export type TemplateWords = { subject: string; body: string };

const FIELD_LABEL: Record<TemplateField, string> = { name: "Name", company: "Company", "personal line": "Personal line", "my name": "My name" };

const useStyles = makeStyles({
  form: { display: "flex", flexDirection: "column", gap: "12px", minWidth: 0, flex: 1, minHeight: 0 },
  text: { flex: 1, minHeight: "220px", display: "flex", flexDirection: "column", "& .fui-Textarea": { flex: 1 }, "& textarea": { maxHeight: "none", height: "100%" } },
  gap: { color: "#8a3b06", background: "#fdf3e9", ":hover": { color: "#6b2f05", background: "#fbe6d3" } },
  paper: {
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    background: "#ffffff",
    padding: "14px 16px",
    overflowY: "auto",
    overflowWrap: "anywhere",
    userSelect: "text",
    minHeight: 0,
  },
  subject: { fontWeight: 600, paddingBottom: "8px", marginBottom: "10px", borderBottom: `1px solid ${tokens.colorNeutralStroke3}` },
  line: { whiteSpace: "pre-wrap", minHeight: "20px" },
  value: { background: "#ebf3fc", color: "#0f548c", borderRadius: "3px", padding: "0 2px" },
  ai: { background: "#f3effb", color: "#5c2e91", borderRadius: "3px", padding: "0 4px" },
  open: { background: "#fdf3e9", color: "#8a3b06", borderRadius: "3px", padding: "0 2px" },
});

/** Subject and Text of a template, buttons that put a field where the cursor is, and what is still to fill in. */
export function TemplateForm({ words, disabled, onChange }: { words: TemplateWords; disabled?: boolean; onChange: (words: TemplateWords) => void }) {
  const s = useCardStyles();
  const c = useStyles();
  const subject = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLTextAreaElement>(null);
  const last = useRef<"subject" | "body">("body");
  const gaps = templateGaps(words.subject, words.body);

  const select = (key: "subject" | "body", from: number, to: number) =>
    requestAnimationFrame(() => {
      const box = key === "subject" ? subject.current : body.current;
      box?.focus();
      box?.setSelectionRange(from, to);
    });
  const insert = (field: TemplateField) => {
    // The AI's sentences belong in the text.
    const key = field === "personal line" ? "body" : last.current;
    const box = key === "subject" ? subject.current : body.current;
    const from = box?.selectionStart ?? words[key].length;
    const to = box?.selectionEnd ?? from;
    const token = `{${field}}`;
    onChange({ ...words, [key]: words[key].slice(0, from) + token + words[key].slice(to) });
    select(key, from + token.length, from + token.length);
  };
  const show = (gap: string) => {
    const key = templateGaps(words.subject).includes(gap) ? "subject" : "body";
    const at = [...words[key].matchAll(/\[([^[\]\n]{1,60})\]/g)].find((m) => m[1].trim() === gap);
    if (at) select(key, at.index, at.index + at[0].length);
  };

  return (
    <div className={c.form}>
      <Field label="Subject">
        <Input
          ref={subject}
          maxLength={300}
          disabled={disabled}
          value={words.subject}
          onFocus={() => (last.current = "subject")}
          onChange={(_, d) => onChange({ ...words, subject: d.value })}
        />
      </Field>
      <Field label="Text" className={c.text}>
        <Textarea
          ref={body}
          maxLength={10000}
          disabled={disabled}
          value={words.body}
          onFocus={() => (last.current = "body")}
          onChange={(_, d) => onChange({ ...words, body: d.value })}
        />
      </Field>
      <div className={s.row} role="group" aria-label="Insert">
        {TEMPLATE_FIELDS.map((f) => (
          <Button
            key={f}
            size="small"
            shape="circular"
            icon={f === "personal line" ? <Sparkle16Regular /> : <Add16Regular />}
            disabled={disabled || (f === "personal line" && /\{personal[\s_-]line\}/i.test(words.body))}
            onClick={() => insert(f)}
          >
            {FIELD_LABEL[f]}
          </Button>
        ))}
      </div>
      {gaps.length > 0 && (
        <div className={s.row} role="group" aria-label="Fill in">
          <span className={s.warn}>Fill in</span>
          {gaps.map((g) => (
            <Button key={g} size="small" shape="circular" appearance="subtle" className={c.gap} disabled={disabled} onClick={() => show(g)}>
              {g}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The email as one lead will get it: what was filled in is marked, and what the AI still writes. */
export function TemplatePreview({ words, values, className }: { words: TemplateWords; values: FillValues; className?: string }) {
  const c = useStyles();
  const line = (l: FilledLine, i: number) => (
    <div key={i} className={c.line}>
      {l.parts.map((p, n) =>
        p.kind === "text" ? (
          <span key={n}>{p.text}</span>
        ) : p.kind === "value" ? (
          <span key={n} className={c.value}>
            {p.text}
          </span>
        ) : p.kind === "gap" ? (
          <span key={n} className={c.open}>{`[${p.text}]`}</span>
        ) : p.kind === "ai" ? (
          <span key={n} className={c.ai}>
            <Sparkle16Regular style={{ verticalAlign: "text-bottom" }} /> Personal line
          </span>
        ) : null,
      )}
      {l.reword && (
        <span className={c.ai}>
          {" "}
          <Sparkle16Regular style={{ verticalAlign: "text-bottom" }} /> {`No ${l.parts.find((p) => p.kind === "missing")!.text}: AI rewords`}
        </span>
      )}
    </div>
  );
  return (
    <div className={mergeClasses(c.paper, className)} role="group" aria-label="Preview" tabIndex={0}>
      <div className={c.subject}>{fillTemplate(words.subject, values).map(line)}</div>
      {fillTemplate(words.body, values).map(line)}
    </div>
  );
}
