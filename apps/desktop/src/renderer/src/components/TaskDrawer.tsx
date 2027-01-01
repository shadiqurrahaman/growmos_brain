import {
  Button,
  DrawerBody,
  DrawerHeader,
  DrawerHeaderTitle,
  makeStyles,
  OverlayDrawer,
  Select,
  Spinner,
  Text,
  Textarea,
  ToggleButton,
  tokens,
  Tooltip,
} from "@fluentui/react-components";
import {
  ArrowCounterclockwise20Regular,
  ArrowUndo20Regular,
  Bot20Regular,
  BotAdd20Regular,
  Checkmark20Regular,
  Copy20Regular,
  Dismiss20Regular,
  Dismiss24Regular,
  ErrorCircle16Regular,
} from "@fluentui/react-icons";
import type { Agent, TaskDetail } from "@growmos/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { timeAgo } from "../time";
import { errorText, useNotify } from "./notify";
import { ActionCardView, useActionCards } from "./ActionCardView";
import { SafeMarkdown } from "./Markdown";
import { DueChip, StatusChip } from "./taskUi";

const useStyles = makeStyles({
  body: { display: "flex", flexDirection: "column", gap: "16px", paddingTop: "8px", paddingBottom: "16px" },
  chips: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" },
  agent: { display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "13px", color: tokens.colorNeutralForeground2 },
  section: { display: "flex", flexDirection: "column", gap: "6px" },
  label: { fontSize: "12px", fontWeight: 600, color: tokens.colorNeutralForeground3 },
  box: {
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    padding: "10px 12px",
    maxHeight: "340px",
    overflowY: "auto",
  },
  chipOn: { background: "#ebf3fc", color: "#0f548c", fontWeight: 600, ":hover": { background: "#ebf3fc", color: "#0f548c" } },
  resultHead: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" },
  grow: { flex: "1" },
  error: { display: "flex", alignItems: "center", gap: "6px", color: "#a4262c", fontSize: "13px" },
  caret: {
    display: "inline-block",
    width: "7px",
    height: "14px",
    background: "#0f6cbd",
    marginLeft: "2px",
    verticalAlign: "text-bottom",
    animationName: { "0%": { opacity: 1 }, "50%": { opacity: 0 }, "100%": { opacity: 1 } },
    animationDuration: "1s",
    animationIterationCount: "infinite",
  },
  actions: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" },
  sendBack: { display: "flex", flexDirection: "column", gap: "8px" },
  assign: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" },
  timeline: { display: "flex", flexDirection: "column", gap: "6px", margin: 0, padding: 0, listStyle: "none" },
  event: { display: "flex", gap: "8px", fontSize: "13px", alignItems: "baseline" },
  dot: { width: "7px", height: "7px", borderRadius: "50%", background: "#8a8a8a", flex: "none", alignSelf: "center" },
  when: { marginLeft: "auto", color: tokens.colorNeutralForeground3, fontSize: "12px", whiteSpace: "nowrap" },
});

/** Right-hand blade for one task: result, Accept / Send back, Retry, Cancel, Assign, update timeline. Live. */
export function TaskDrawer({
  taskId,
  toasterId,
  onClose,
  onAgentsChanged,
}: {
  taskId: string | null;
  toasterId: string;
  onClose: () => void;
  onAgentsChanged?: () => void;
}) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  // null until read. Holds only agents that are on.
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [version, setVersion] = useState<number | null>(null);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [assignTo, setAssignTo] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const seq = useRef(0);
  const cards = useActionCards({ taskId: taskId ?? undefined }, (message) => notify(message, "error"));

  const load = useCallback(async () => {
    if (!taskId) return;
    const mine = ++seq.current;
    try {
      const d = await window.growmos.tasks.get(taskId);
      if (mine !== seq.current) return;
      setDetail(d);
    } catch (err) {
      notify(errorText(err), "error");
    }
  }, [taskId, notify]);

  useEffect(() => {
    setDetail(null);
    setVersion(null);
    setFeedbackOpen(false);
    setFeedback("");
    setAssignTo("");
    setAgents(null);
    if (!taskId) return;
    void load();
    window.growmos.agents
      .list()
      .then(setAgents)
      .catch((err: unknown) => notify(errorText(err), "error"));
    return window.growmos.tasks.onEvent((e) => {
      if (e.type === "task" && e.task.id === taskId) void load();
      if (e.type === "plan" && e.plan.tasks.some((t) => t.id === taskId)) void load();
    });
  }, [taskId, load, notify]);

  // The text so far only refreshes with a fresh read, so poll lightly while the agent writes.
  const working = detail?.status === "working";
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => void load(), 1500);
    return () => clearInterval(t);
  }, [working, load]);

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    try {
      await fn();
      await load();
    } catch (err) {
      notify(errorText(err), "error");
    } finally {
      setBusy(null);
    }
  }

  const d = detail;
  const results = d?.results ?? [];
  const shown = results.find((r) => r.version === version) ?? results[results.length - 1] ?? null;
  const active = (agents ?? []).filter((a) => a.status === "active");
  const stopped = d?.status === "failed" || d?.status === "cancelled";
  // Its agent was archived or its plugin disabled: a retry would only be refused, so offer another agent.
  const agentOff = agents !== null && !!d?.agentId && !active.some((a) => a.id === d.agentId);

  return (
    <OverlayDrawer open={taskId !== null} position="end" size="medium" onOpenChange={(_, data) => !data.open && onClose()}>
      <DrawerHeader>
        <DrawerHeaderTitle action={<Button appearance="subtle" aria-label="Close" icon={<Dismiss24Regular />} onClick={onClose} />}>
          {d?.title ?? "Task"}
        </DrawerHeaderTitle>
      </DrawerHeader>
      <DrawerBody>
        {!d ? (
          <Spinner size="small" />
        ) : (
          <div className={s.body}>
            <div className={s.chips}>
              <StatusChip status={d.status} />
              {d.agentName && (
                <span className={s.agent}>
                  <Bot20Regular /> {d.agentName}
                </span>
              )}
              <DueChip task={d} />
            </div>

            {d.status === "failed" && d.error && (
              <div className={s.error}>
                <ErrorCircle16Regular /> {d.error}
              </div>
            )}

            {d.brief && (
              <div className={s.section}>
                <span className={s.label}>Brief</span>
                <SafeMarkdown text={d.brief} />
              </div>
            )}

            {d.status === "working" && (
              <div className={s.section}>
                <span className={s.label}>Writing</span>
                <div className={s.box} aria-live="polite">
                  {d.partialContent ? <span style={{ whiteSpace: "pre-wrap" }}>{d.partialContent}</span> : <Spinner size="tiny" />}
                  <span className={s.caret} aria-label="Writing" />
                </div>
              </div>
            )}

            {shown && (
              <div className={s.section}>
                <div className={s.resultHead}>
                  <span className={s.label}>Result</span>
                  {results.length > 1 &&
                    results.map((r) => (
                      <ToggleButton
                        key={r.version}
                        className={r.version === shown.version ? s.chipOn : undefined}
                        size="small"
                        shape="circular"
                        checked={r.version === shown.version}
                        onClick={() => setVersion(r.version)}
                        aria-label={`Version ${r.version}`}
                      >
                        {`v${r.version}`}
                      </ToggleButton>
                    ))}
                  <span className={s.grow} />
                  <Tooltip content="Copy" relationship="label">
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<Copy20Regular />}
                      onClick={() => void navigator.clipboard.writeText(shown.content).then(() => notify("Copied"), () => notify("Could not copy", "error"))}
                    />
                  </Tooltip>
                </div>
                {shown.feedback && <Text size={200}>{`Feedback: ${shown.feedback}`}</Text>}
                <div className={s.box} aria-label="Result">
                  <SafeMarkdown text={shown.content} />
                </div>
              </div>
            )}

            {cards.map((card) => (
              <ActionCardView key={card.id} card={card} toasterId={toasterId} />
            ))}

            {d.status === "review" && (
              <div className={s.sendBack}>
                <div className={s.actions}>
                  <Button
                    appearance="primary"
                    icon={busy === "accept" ? <Spinner size="tiny" /> : <Checkmark20Regular />}
                    disabled={busy !== null}
                    onClick={() =>
                      void run("accept", async () => {
                        await window.growmos.tasks.accept(d.id);
                        notify("Accepted");
                      })
                    }
                  >
                    Accept
                  </Button>
                  <Button icon={<ArrowUndo20Regular />} disabled={busy !== null} onClick={() => setFeedbackOpen((o) => !o)}>
                    Send back
                  </Button>
                </div>
                {feedbackOpen && (
                  <>
                    <Textarea aria-label="Feedback" placeholder="What should change?" rows={3} value={feedback} onChange={(_, x) => setFeedback(x.value)} />
                    <div className={s.actions}>
                      <Button
                        appearance="primary"
                        icon={busy === "back" ? <Spinner size="tiny" /> : <ArrowUndo20Regular />}
                        disabled={busy !== null || !feedback.trim()}
                        onClick={() =>
                          void run("back", async () => {
                            await window.growmos.tasks.sendBack(d.id, feedback.trim());
                            setFeedback("");
                            setFeedbackOpen(false);
                            setVersion(null);
                            notify("Sent back");
                          })
                        }
                      >
                        Send
                      </Button>
                    </div>
                  </>
                )}
              </div>
            )}

            {stopped && agentOff && (
              <Text size={200} weight="semibold">
                Agent turned off
              </Text>
            )}

            {stopped && !agentOff && (
              <div className={s.actions}>
                <Button
                  appearance="primary"
                  icon={busy === "retry" ? <Spinner size="tiny" /> : <ArrowCounterclockwise20Regular />}
                  disabled={busy !== null}
                  onClick={() =>
                    void run("retry", async () => {
                      await window.growmos.tasks.retry(d.id);
                      notify("Trying again");
                    })
                  }
                >
                  Retry
                </Button>
              </div>
            )}

            {(d.status === "queued" || d.status === "working") && (
              <div className={s.actions}>
                <Button
                  icon={busy === "cancel" ? <Spinner size="tiny" /> : <Dismiss20Regular />}
                  disabled={busy !== null}
                  onClick={() =>
                    void run("cancel", async () => {
                      await window.growmos.tasks.cancel(d.id);
                      notify("Cancelled");
                    })
                  }
                >
                  Cancel task
                </Button>
              </div>
            )}

            {(d.status === "needs_agent" || d.status === "draft" || (stopped && agentOff)) && (
              <div className={s.assign}>
                <Select aria-label="Agent" value={assignTo} onChange={(_, x) => setAssignTo(x.value)} style={{ minWidth: "180px" }}>
                  <option value="">Pick an agent</option>
                  {active.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </Select>
                <Button
                  appearance="primary"
                  icon={busy === "assign" ? <Spinner size="tiny" /> : <Checkmark20Regular />}
                  disabled={busy !== null || !assignTo}
                  onClick={() =>
                    void run("assign", async () => {
                      await window.growmos.tasks.assign(d.id, assignTo);
                      setAssignTo("");
                      notify("Assigned");
                    })
                  }
                >
                  Assign
                </Button>
                {d.suggestedAgent && (
                  <Button
                    icon={busy === "create" ? <Spinner size="tiny" /> : <BotAdd20Regular />}
                    disabled={busy !== null}
                    onClick={() =>
                      void run("create", async () => {
                        const a = await window.growmos.tasks.createSuggestedAgent(d.id);
                        onAgentsChanged?.();
                        const list = await window.growmos.agents.list();
                        setAgents(list);
                        notify(`${a.name} created`);
                      })
                    }
                  >
                    {`Create ${d.suggestedAgent.name}`}
                  </Button>
                )}
              </div>
            )}

            {d.events.length > 0 && (
              <div className={s.section}>
                <span className={s.label}>Updates</span>
                <ul className={s.timeline} aria-label="Updates">
                  {[...d.events].reverse().map((ev) => (
                    <li key={ev.id} className={s.event}>
                      <span className={s.dot} aria-hidden="true" />
                      <span>{ev.text}</span>
                      <span className={s.when}>{timeAgo(ev.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </DrawerBody>
    </OverlayDrawer>
  );
}
