import {
  Button,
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
import { ArrowLeft20Regular, Edit20Regular } from "@fluentui/react-icons";
import type { PluginInfo, PluginSetupQuestion } from "@growmos/shared";
import { useEffect, useRef, useState } from "react";
import { useDrafts } from "./drafts";
import { ErrorBoundary } from "./ErrorBoundary";
import { StatusChip } from "./InterviewDialog";
import { useNotify } from "./notify";
import { ignoreRepeatClick, openAgentPage, usePlugins } from "./plugins";
import { PluginIcon } from "./pluginUi";

const useStyles = makeStyles({
  surface: { width: "560px", maxWidth: "calc(100vw - 48px)", padding: "0" },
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
  name: { color: "#0f548c", fontWeight: 600, fontSize: "13px" },
  count: { color: tokens.colorNeutralForeground3, fontSize: "13px" },
  content: { display: "flex", flexDirection: "column", gap: "14px", padding: "20px 20px 8px", minHeight: "170px" },
  question: { fontSize: "20px", lineHeight: "26px", fontWeight: 600 },
  area: { width: "100%" },
  foot: { display: "flex", alignItems: "center", gap: "8px", padding: "12px 20px 16px" },
  grow: { flex: "1" },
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
});

/** A plugin's setup questions, one at a time, then the list of answers (also where they are edited later). */
export function PluginSetupDialog({ pluginId, toasterId, onClose }: { pluginId: string; toasterId: string; onClose: () => void }) {
  const plugin = usePlugins()?.find((p) => p.id === pluginId);
  return <ErrorBoundary fallback={null}>{plugin && <Body plugin={plugin} toasterId={toasterId} onClose={onClose} />}</ErrorBoundary>;
}

function Body({ plugin, toasterId, onClose }: { plugin: PluginInfo; toasterId: string; onClose: () => void }) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const qs = plugin.setup;
  const agent = plugin.agents[0];
  // Start on the first open question, else the list of answers (index = qs.length).
  const [idx, setIdx] = useState(() => {
    const open = qs.findIndex((q) => q.status === "pending");
    return open >= 0 ? open : qs.length;
  });
  const { drafts, type, drop, run: runDraft, busy, saving } = useDrafts(notify);
  // Editing from the list returns to it instead of walking on.
  const [fromList, setFromList] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const listTitle = useRef<HTMLSpanElement>(null);
  const q = qs[idx];
  const text = (q && (drafts[q.id]?.text ?? q.answer)) ?? "";

  // Every view change moves the focus, so it never stays on a button that is gone (Esc would stop working).
  useEffect(() => {
    const t = setTimeout(() => (area.current ?? listTitle.current)?.focus(), 60);
    return () => clearTimeout(t);
  }, [idx]);

  const goAsk = (i: number, list = false) => {
    setIdx(i);
    setFromList(list);
  };
  const advance = () => goAsk(fromList ? qs.length : idx + 1);

  /** Saves the draft of a question if it is non-empty and differs from the answer. */
  async function save(x: PluginSetupQuestion) {
    const draft = drafts[x.id];
    const t = draft?.text.trim();
    if (t && t !== (x.answer ?? "")) await window.growmos.plugins.answer(plugin.id, x.id, t, draft.base);
  }
  const run = (x: PluginSetupQuestion, fn: () => Promise<unknown>) =>
    runDraft(x.id, fn, async () => (await window.growmos.plugins.list()).find((p) => p.id === plugin.id)?.setup.find((y) => y.id === x.id)?.version);

  const next = async () => {
    if (!q || !text.trim() || saving.current) return;
    if (await run(q, () => save(q))) advance();
  };
  const skip = async () => {
    if (!q || saving.current) return;
    if (await run(q, () => window.growmos.plugins.skip(plugin.id, q.id))) advance();
  };
  /** Finish later, Esc, Done, Open agent: what was typed is saved first. */
  const close = async (then?: () => void) => {
    if (saving.current) return;
    for (const [i, x] of qs.entries()) {
      if (!drafts[x.id]) continue;
      if (!(await run(x, () => save(x)))) return goAsk(i, fromList || i !== idx);
    }
    onClose();
    then?.();
  };

  return (
    <Dialog
      open
      onOpenChange={(_, d) => {
        // A click outside must not throw the typing away.
        if (!d.open && d.type !== "backdropClick") void close();
      }}
    >
      <DialogSurface className={s.surface} aria-label={`${plugin.name} setup`} onClickCapture={ignoreRepeatClick}>
        <DialogBody className={s.body}>
          <div className={s.head}>
            <PluginIcon id={plugin.id} />
            <div className={s.headMain}>
              <div className={s.headRow}>
                <span className={s.name}>{plugin.name}</span>
                {q && (
                  <span className={s.count} aria-label={`Question ${idx + 1} of ${qs.length}`}>
                    {idx + 1} / {qs.length}
                  </span>
                )}
              </div>
              {q ? (
                <ProgressBar value={(idx + 1) / qs.length} aria-label="Progress" />
              ) : (
                <Text ref={listTitle} tabIndex={-1} weight="semibold">
                  Setup
                </Text>
              )}
            </div>
          </div>

          {q ? (
            <>
              <div className={s.content}>
                <div className={s.question} id="plugin-question">
                  {q.text}
                </div>
                <Textarea
                  ref={area}
                  className={s.area}
                  textarea={{ "aria-labelledby": "plugin-question", rows: 3 }}
                  resize="vertical"
                  placeholder={q.hint}
                  value={text}
                  readOnly={busy}
                  onChange={(_, d) => type(q.id, d.value, q.version)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault();
                      void next();
                    }
                  }}
                />
              </div>
              <div className={s.foot}>
                <Button icon={<ArrowLeft20Regular />} disabled={idx === 0 || fromList} disabledFocusable={busy} onClick={() => goAsk(idx - 1)}>
                  Back
                </Button>
                <Button appearance="subtle" disabledFocusable={busy} onClick={() => void close()}>
                  Finish later
                </Button>
                <span className={s.grow} />
                <Button onClick={() => void skip()} disabledFocusable={busy}>
                  Skip
                </Button>
                <Tooltip content="Ctrl+Enter" relationship="description">
                  <Button appearance="primary" disabledFocusable={!text.trim() || busy} icon={busy ? <Spinner size="tiny" /> : undefined} onClick={() => void next()}>
                    Next
                  </Button>
                </Tooltip>
              </div>
            </>
          ) : (
            <>
              <div className={s.content}>
                <div role="list" aria-label="Answers">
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
                <Button onClick={() => void close()}>Done</Button>
                {plugin.state === "enabled" && agent && (
                  <Button
                    appearance="primary"
                    onClick={() => void close(() => openAgentPage(agent.id))}
                  >
                    Open agent
                  </Button>
                )}
              </div>
            </>
          )}
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
