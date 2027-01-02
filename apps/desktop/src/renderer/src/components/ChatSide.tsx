import { Button, makeStyles, mergeClasses, Spinner, Textarea, tokens } from "@fluentui/react-components";
import { Send20Regular } from "@fluentui/react-icons";
import { useEffect, useRef, type ReactNode } from "react";
import { useCardStyles } from "./cardStyles";

const useStyles = makeStyles({
  side: {
    width: "320px",
    flexShrink: 0,
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    background: "#faf9f8",
    borderLeft: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  /** Half each. */
  half: { flex: "1 1 0", minHeight: 0, display: "flex", flexDirection: "column" },
  above: { borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  head: { padding: "14px 14px 8px", fontWeight: 600 },
  log: { flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: "8px", padding: "0 14px 8px" },
  empty: { margin: "auto 0", display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "8px" },
  line: {
    maxWidth: "90%",
    padding: "6px 10px",
    borderRadius: tokens.borderRadiusLarge,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: "4px",
    flexShrink: 0,
  },
  you: { alignSelf: "flex-end", background: "#ebf3fc" },
  ai: { alignSelf: "flex-start", background: "#ffffff", border: `1px solid ${tokens.colorNeutralStroke2}` },
  foot: { display: "flex", alignItems: "flex-end", gap: "6px", padding: "8px 14px 14px" },
  input: { flex: 1, minWidth: 0 },
});

/** The chat at the side of a window: messages, starter chips while empty, and the box. Enter sends. */
export function ChatSide({
  title,
  hint,
  chips,
  lines,
  working,
  error,
  value,
  onChange,
  onSend,
  disabled,
  busy,
  inputLabel,
  autoFocus,
  above,
}: {
  title: string;
  hint: string;
  chips: { label: string; text: string }[];
  /** `extra`: what belongs under one message. */
  lines: { from: "you" | "ai"; text: string; extra?: ReactNode }[];
  /** What it is doing right now, or "". */
  working: string;
  error: string;
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  disabled?: boolean;
  /** An answer is on the way: typing goes on, sending waits. */
  busy: boolean;
  inputLabel: string;
  autoFocus?: boolean;
  /** Takes the upper half, the chat the lower one. */
  above?: ReactNode;
}) {
  const s = useCardStyles();
  const c = useStyles();
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // In braces: it returns a promise now, which React would call as the clean-up.
    end.current?.scrollIntoView({ block: "nearest" });
  }, [lines.length, working]);

  return (
    <aside className={c.side} aria-label={title}>
      {above && <div className={mergeClasses(c.half, c.above)}>{above}</div>}
      <div className={c.half}>
        <div className={c.head}>{title}</div>
        <div className={c.log} role="log" aria-label={`${title} chat`}>
          {!lines.length && (
            <div className={c.empty}>
              <span className={s.muted}>{hint}</span>
              {chips.map((chip) => (
                <Button
                  key={chip.label}
                  size="small"
                  shape="circular"
                  disabled={disabled}
                  onClick={() => {
                    onChange(chip.text);
                    input.current?.focus();
                  }}
                >
                  {chip.label}
                </Button>
              ))}
            </div>
          )}
          {lines.map((l, i) => (
            <div key={i} className={mergeClasses(c.line, l.from === "you" ? c.you : c.ai)}>
              <span>{l.text}</span>
              {l.extra}
            </div>
          ))}
          {working && <Spinner size="tiny" label={working} />}
          {error && (
            <span className={s.error} role="alert">
              {error}
            </span>
          )}
          <div ref={end} />
        </div>
        <div className={c.foot}>
          <Textarea
            className={c.input}
            textarea={{ ref: input, rows: 2, autoFocus }}
            aria-label={inputLabel}
            placeholder={inputLabel}
            maxLength={4000}
            value={value}
            disabled={disabled}
            onChange={(_, d) => onChange(d.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              onSend();
            }}
          />
          <Button appearance="primary" aria-label="Ask" icon={<Send20Regular />} disabled={disabled || busy || !value.trim()} onClick={onSend} />
        </div>
      </div>
    </aside>
  );
}
