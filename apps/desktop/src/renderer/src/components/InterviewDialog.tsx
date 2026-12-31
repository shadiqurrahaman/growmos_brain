import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogSurface,
  makeStyles,
  ProgressBar,
  Spinner,
  Text,
  Textarea,
  tokens,
  Tooltip,
} from "@fluentui/react-components";
import {
  ArrowLeft20Regular,
  CheckmarkCircle20Filled,
  ClipboardPaste20Regular,
  Edit20Regular,
} from "@fluentui/react-icons";
import type { InterviewDraft, InterviewQuestion, InterviewQuestionId, InterviewStatus } from "@growmos/shared";
import { useEffect, useRef, useState } from "react";
import { useDrafts } from "./drafts";
import { ErrorBoundary } from "./ErrorBoundary";
import { useInterview } from "./interview";
import { errorText, useNotify } from "./notify";
import { ignoreRepeatClick } from "./plugins";

// An existing Knowledge entry the engine suggests for a question nobody has answered yet.
const suggestionOf = (q: InterviewQuestion | undefined) => (q && !q.answer ? q.suggestion : null);
const startText = (q: InterviewQuestion | undefined) => q?.answer ?? suggestionOf(q)?.text ?? "";

const versionOf = (q: InterviewQuestion | undefined) => suggestionOf(q)?.version ?? q?.version ?? undefined;

// A stale edit is refused when the version moved on. Keeping a suggestion adopts the old entry (no duplicate).
const saveAnswer = (q: InterviewQuestion, text: string, base = versionOf(q)) => {
  const sug = suggestionOf(q);
  return sug ? window.growmos.interview.answer(q.id, text, base, sug.entryId) : window.growmos.interview.answer(q.id, text, base);
};

const useStyles = makeStyles({
  surface: { width: "640px", maxWidth: "calc(100vw - 48px)", padding: "0" },
  body: { display: "flex", flexDirection: "column", gap: "0", padding: "0", overflow: "hidden" },
  head: {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    padding: "14px 20px 12px",
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  headMain: { flex: "1", minWidth: 0, display: "flex", flexDirection: "column", gap: "6px" },
  headRow: { display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "12px" },
  block: { color: "#0f548c", fontWeight: 600, fontSize: "13px" },
  count: { color: tokens.colorNeutralForeground3, fontSize: "13px" },
  content: { display: "flex", flexDirection: "column", gap: "14px", padding: "22px 20px 8px", minHeight: "250px" },
  question: { fontSize: "22px", lineHeight: "28px", fontWeight: 600 },
  area: { width: "100%" },
  foot: { display: "flex", alignItems: "center", gap: "8px", padding: "12px 20px 16px" },
  grow: { flex: "1" },
  list: { display: "flex", flexDirection: "column", maxHeight: "450px", overflowY: "auto" },
  row: {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    padding: "10px 0",
    borderBottom: `1px solid ${tokens.colorNeutralStroke3}`,
    ":last-child": { borderBottom: "none" },
  },
  rowMain: { flex: "1", minWidth: 0, display: "flex", flexDirection: "column", gap: "2px" },
  preview: {
    color: tokens.colorNeutralForeground2,
    fontSize: "13px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  draft: { display: "flex", flexDirection: "column", gap: "6px", padding: "10px 0", borderBottom: `1px solid ${tokens.colorNeutralStroke3}` },
  done: { margin: "auto", display: "flex", alignItems: "center", gap: "8px", color: "#107c10" },
});

type Mode = "ask" | "paste" | "drafts" | "review";

export function StatusChip({ status }: { status: InterviewQuestion["status"] }) {
  if (status === "answered") return <Badge appearance="tint" color="success">Answered</Badge>;
  if (status === "skipped") return <Badge appearance="tint" color="warning">Skipped</Badge>;
  return <Badge appearance="outline" color="subtle">Not answered</Badge>;
}

export function InterviewDialog({
  at,
  onClose,
  toasterId,
}: {
  /** A question to open on, "paste" for the paste view, or null to resume at the first open question. */
  at: InterviewQuestionId | "paste" | null;
  onClose: () => void;
  toasterId: string;
}) {
  const status = useInterview();
  return (
    <ErrorBoundary fallback={null}>
      {status && <Body status={status} at={at} onClose={onClose} toasterId={toasterId} />}
    </ErrorBoundary>
  );
}

function Body({
  status,
  at,
  onClose,
  toasterId,
}: {
  status: InterviewStatus;
  at: InterviewQuestionId | "paste" | null;
  onClose: () => void;
  toasterId: string;
}) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const qs = status.questions;
  const last = qs.length - 1;

  // Where to start: the chosen question, else the first open one, else the review.
  const [start] = useState(() => {
    if (at === "paste") return { mode: "paste" as Mode, idx: 0 };
    if (at) return { mode: "ask" as Mode, idx: Math.max(0, qs.findIndex((q) => q.id === at)) };
    const open = qs.findIndex((q) => q.status === "pending");
    if (open >= 0) return { mode: "ask" as Mode, idx: open };
    const skipped = qs.findIndex((q) => q.status === "skipped");
    return skipped >= 0 ? { mode: "ask" as Mode, idx: skipped } : { mode: "review" as Mode, idx: 0 };
  });
  const [mode, setMode] = useState<Mode>(start.mode);
  const [idx, setIdx] = useState(start.idx);
  // Typed but not saved, per question (the pasted drafts below are separate).
  const { drafts: typed, type, drop, run: runDraft, busy: savingNow, saving } = useDrafts(notify);
  const [working, setWorking] = useState(false);
  const busy = savingNow || working;
  // Editing from the review returns to it instead of walking on through the questions.
  const [fromReview, setFromReview] = useState(false);
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [pasted, setPasted] = useState("");
  const [drafts, setDrafts] = useState<(InterviewDraft & { checked: boolean })[]>([]);
  const area = useRef<HTMLTextAreaElement>(null);
  const title = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    window.growmos.ai
      .status()
      .then((a) => setHasKey(a.hasKey))
      .catch(() => setHasKey(false));
  }, []);

  // Every view change moves the focus, so it never stays on a button that is gone (Esc would stop working).
  useEffect(() => {
    const t = setTimeout(() => (area.current ?? title.current)?.focus(), 60);
    return () => clearTimeout(t);
  }, [mode, idx]);

  const q = qs[idx];
  const text = (q && typed[q.id]?.text) ?? startText(q);
  const goAsk = (i: number, review = false) => {
    setIdx(i);
    setFromReview(review);
    setMode("ask");
  };
  const advance = () => {
    if (fromReview || idx >= last) {
      setFromReview(false);
      setMode("review");
    } else goAsk(idx + 1);
  };

  const run = (x: InterviewQuestion, fn: () => Promise<unknown>) =>
    runDraft(x.id, fn, async () => versionOf((await window.growmos.interview.status()).questions.find((y) => y.id === x.id)));

  async function next() {
    const t = text.trim();
    if (!q || !t || saving.current) return;
    // Next confirms what is shown, also an untouched suggestion.
    const save = async () => {
      if (t !== (q.answer ?? "")) await saveAnswer(q, t, typed[q.id] ? typed[q.id].base : versionOf(q));
    };
    if (await run(q, save)) advance();
  }

  async function skip() {
    if (!q || saving.current) return;
    if (await run(q, () => window.growmos.interview.skip(q.id))) advance();
  }

  /** Finish later, Esc, Done: what was typed is saved first. An untouched suggestion or a pasted draft is not. */
  async function close() {
    if (saving.current) return;
    for (const [i, x] of qs.entries()) {
      const draft = typed[x.id];
      const t = draft?.text.trim();
      if (!t || t === startText(x).trim()) continue;
      if (!(await run(x, () => saveAnswer(x, t, draft.base)))) return goAsk(i, fromReview || i !== idx);
    }
    onClose();
  }

  async function read() {
    if (busy) return;
    setWorking(true);
    try {
      const found = await window.growmos.interview.extract(pasted);
      if (found.length === 0) {
        notify("Nothing found");
        return;
      }
      // Do not tick questions that already have an answer: saving would replace it.
      setDrafts(found.map((d) => ({ ...d, checked: qs.find((x) => x.id === d.questionId)?.status !== "answered" })));
      setMode("drafts");
    } catch (err) {
      notify(errorText(err), "error");
    } finally {
      setWorking(false);
    }
  }

  async function saveDrafts() {
    const chosen = drafts.filter((d) => d.checked && d.text.trim());
    if (chosen.length === 0 || busy) return;
    setWorking(true);
    let saved = 0;
    try {
      for (const d of chosen) {
        const dq = qs.find((x) => x.id === d.questionId);
        if (dq) await saveAnswer(dq, d.text.trim());
        // The pasted answer replaces anything typed for this question.
        drop(d.questionId);
        saved++;
      }
      notify(saved === 1 ? "1 answer saved" : `${saved} answers saved`);
      setPasted("");
      setMode("review");
    } catch (err) {
      notify(errorText(err), "error");
    } finally {
      setWorking(false);
    }
  }

  const pasteButton = (
    <Tooltip content={hasKey === false ? "Add an AI key in Settings" : "Paste your About text"} relationship="description">
      <Button
        size="small"
        appearance="subtle"
        icon={<ClipboardPaste20Regular />}
        disabledFocusable={hasKey !== true || busy}
        onClick={() => hasKey === true && !busy && setMode("paste")}
      >
        Paste instead
      </Button>
    </Tooltip>
  );

  const finishLater = (
    <Button appearance="subtle" disabledFocusable={busy} onClick={() => void close()}>
      Finish later
    </Button>
  );

  return (
    <Dialog
      open
      onOpenChange={(_, d) => {
        // A click outside must not throw the typing away.
        if (!d.open && d.type !== "backdropClick") void close();
      }}
    >
      <DialogSurface className={s.surface} aria-label="Profile interview" onClickCapture={ignoreRepeatClick}>
        <DialogBody className={s.body}>
          <div className={s.head}>
            <div className={s.headMain}>
              {mode === "ask" && q ? (
                <>
                  <div className={s.headRow}>
                    <span className={s.block}>{q.blockName}</span>
                    <span className={s.count} aria-label={`Question ${idx + 1} of ${qs.length}`}>
                      {idx + 1} / {qs.length}
                    </span>
                  </div>
                  <ProgressBar value={(idx + 1) / qs.length} aria-label="Progress" />
                </>
              ) : (
                <Text ref={title} tabIndex={-1} weight="semibold" size={400}>
                  {mode === "review" ? "Your profile" : "Paste instead"}
                </Text>
              )}
            </div>
            {(mode === "ask" || mode === "review") && pasteButton}
          </div>

          {mode === "ask" && q && (
            <>
              <div className={s.content}>
                <div className={s.question} id="iv-question">
                  {q.text}
                </div>
                {suggestionOf(q) && (
                  <Tooltip content={`Existing entry: ${suggestionOf(q)!.title}`} relationship="description">
                    <Badge appearance="tint" color="informative" style={{ alignSelf: "flex-start" }} tabIndex={0}>
                      From: {suggestionOf(q)!.title}
                    </Badge>
                  </Tooltip>
                )}
                <Textarea
                  ref={area}
                  className={s.area}
                  textarea={{ "aria-labelledby": "iv-question", rows: 5 }}
                  resize="vertical"
                  placeholder={q.hint}
                  value={text}
                  readOnly={busy}
                  onChange={(_, d) => type(q.id, d.value, versionOf(q))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault();
                      void next();
                    }
                  }}
                />
              </div>
              <div className={s.foot}>
                <Button icon={<ArrowLeft20Regular />} disabled={idx === 0 || fromReview} disabledFocusable={busy} onClick={() => goAsk(idx - 1)}>
                  Back
                </Button>
                {finishLater}
                <span className={s.grow} />
                <Button onClick={() => void skip()} disabledFocusable={busy}>
                  Skip
                </Button>
                <Tooltip content="Ctrl+Enter" relationship="description">
                  <Button
                    appearance="primary"
                    disabledFocusable={!text.trim() || busy}
                    icon={busy ? <Spinner size="tiny" /> : undefined}
                    onClick={() => void next()}
                  >
                    Next
                  </Button>
                </Tooltip>
              </div>
            </>
          )}

          {mode === "paste" && (
            <>
              <div className={s.content}>
                <Textarea
                  ref={area}
                  className={s.area}
                  textarea={{ "aria-label": "Your About text", rows: 9 }}
                  resize="vertical"
                  placeholder="Your About text or bio"
                  value={pasted}
                  onChange={(_, d) => setPasted(d.value)}
                />
              </div>
              <div className={s.foot}>
                <Button icon={<ArrowLeft20Regular />} onClick={() => setMode("ask")}>
                  Back
                </Button>
                <span className={s.grow} />
                <Button
                  appearance="primary"
                  disabledFocusable={!pasted.trim() || busy}
                  icon={busy ? <Spinner size="tiny" /> : undefined}
                  onClick={() => void read()}
                >
                  {busy ? "Reading" : "Read"}
                </Button>
              </div>
            </>
          )}

          {mode === "drafts" && (
            <>
              <div className={s.content}>
                <div className={s.list} role="group" aria-label="Drafts">
                  {drafts.map((d, i) => {
                    const dq = qs.find((x) => x.id === d.questionId);
                    return (
                      <div key={d.questionId} className={s.draft}>
                        <Checkbox
                          checked={d.checked}
                          label={dq?.text ?? d.questionId}
                          onChange={(_, c) => setDrafts((all) => all.map((x, j) => (j === i ? { ...x, checked: c.checked === true } : x)))}
                        />
                        {dq?.status === "answered" && <Badge appearance="tint" color="warning" size="small" style={{ alignSelf: "flex-start" }}>Replaces your answer</Badge>}
                        <Textarea
                          className={s.area}
                          textarea={{ "aria-label": `Draft: ${dq?.text ?? d.questionId}`, rows: 3 }}
                          resize="vertical"
                          value={d.text}
                          onChange={(_, v) => setDrafts((all) => all.map((x, j) => (j === i ? { ...x, text: v.value } : x)))}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className={s.foot}>
                <Button icon={<ArrowLeft20Regular />} onClick={() => setMode("paste")}>
                  Back
                </Button>
                <span className={s.grow} />
                <Button
                  appearance="primary"
                  disabledFocusable={busy || !drafts.some((d) => d.checked && d.text.trim())}
                  icon={busy ? <Spinner size="tiny" /> : undefined}
                  onClick={() => void saveDrafts()}
                >
                  Save selected
                </Button>
              </div>
            </>
          )}

          {mode === "review" && (
            <>
              <div className={s.content}>
                {status.done && (
                  <div className={s.done}>
                    <CheckmarkCircle20Filled /> All answered
                  </div>
                )}
                <div className={s.list} role="list" aria-label="Answers">
                  {qs.map((x, i) => (
                    <div key={x.id} className={s.row} role="listitem">
                      <div className={s.rowMain}>
                        <Text weight="semibold" size={300}>
                          {x.text}
                        </Text>
                        {x.answer && <span className={s.preview}>{x.answer}</span>}
                      </div>
                      <StatusChip status={x.status} />
                      <Button size="small" appearance="subtle" icon={<Edit20Regular />} aria-label={`Edit: ${x.text}`} onClick={() => goAsk(i, true)}>
                        Edit
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
              <div className={s.foot}>
                <span className={s.grow} />
                <Button appearance="primary" onClick={() => void close()}>
                  Done
                </Button>
              </div>
            </>
          )}
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
