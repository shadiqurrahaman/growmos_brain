import { Badge, Button, Field, Input, makeStyles, Select, Spinner, Text, Textarea, tokens, Tooltip } from "@fluentui/react-components";
import {
  Bot20Regular,
  BotAdd20Regular,
  Checkmark20Regular,
  ChevronRight16Regular,
  Delete20Regular,
  Dismiss20Regular,
  Edit20Regular,
  TaskListLtr20Regular,
} from "@fluentui/react-icons";
import type { Agent, Plan, Task } from "@growmos/shared";
import { useCallback, useEffect, useState } from "react";
import { errorText, useNotify } from "./notify";
import { DueChip, StatusChip } from "./taskUi";

const useStyles = makeStyles({
  card: {
    background: "#ffffff",
    border: "1px solid #c7e0f4",
    borderLeft: "3px solid #0f6cbd",
    borderRadius: tokens.borderRadiusXLarge,
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    width: "100%",
  },
  head: { display: "flex", alignItems: "center", gap: "8px", padding: "10px 12px 6px" },
  icon: { color: "#0f6cbd", display: "flex" },
  summary: { flex: "1", minWidth: 0, overflowWrap: "anywhere" },
  row: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexWrap: "wrap",
    padding: "8px 12px",
    borderTop: `1px solid ${tokens.colorNeutralStroke3}`,
  },
  rowButton: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexWrap: "wrap",
    width: "100%",
    padding: "8px 12px",
    border: "none",
    borderTop: `1px solid ${tokens.colorNeutralStroke3}`,
    background: "transparent",
    font: "inherit",
    color: tokens.colorNeutralForeground1,
    textAlign: "left",
    cursor: "pointer",
    ":hover": { background: "#f5faff" },
  },
  title: { flex: "1 1 160px", minWidth: 0, overflowWrap: "anywhere", fontWeight: 600, fontSize: "14px" },
  agent: { display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "13px", color: tokens.colorNeutralForeground2 },
  editor: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    padding: "10px 12px 12px",
    borderTop: `1px solid ${tokens.colorNeutralStroke3}`,
    background: "#faf9f8",
  },
  editorRow: { display: "flex", gap: "10px", flexWrap: "wrap" },
  actions: {
    display: "flex",
    gap: "6px",
    justifyContent: "flex-end",
    padding: "8px 12px 10px",
    borderTop: `1px solid ${tokens.colorNeutralStroke3}`,
  },
});

type Draft = { taskId: string; title: string; brief: string; agentId: string; dueDate: string };

/**
 * A plan proposed by the master agent. Pending = editable with Approve / Reject; otherwise read-only rows with
 * live task status that open the task drawer. Keeps itself fresh from tasks.onEvent.
 */
export function PlanCard({
  planId,
  agents,
  toasterId,
  openTask,
  onAgentsChanged,
}: {
  planId: string;
  agents: Agent[];
  toasterId: string;
  openTask: (taskId: string) => void;
  /** Called after an agent is created from a suggestion, so lists can refresh. */
  onAgentsChanged?: () => void;
}) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [missing, setMissing] = useState(false);
  const [edit, setEdit] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    window.growmos.plans
      .get(planId)
      .then((p) => {
        if (!live) return;
        if (p) setPlan(p);
        else setMissing(true);
      })
      .catch((err: unknown) => notify(errorText(err), "error"));
    const off = window.growmos.tasks.onEvent((e) => {
      if (e.type === "plan" && e.plan.id === planId) setPlan(e.plan);
      if (e.type === "task" && e.task.planId === planId) {
        setPlan((prev) => (prev ? { ...prev, tasks: prev.tasks.map((t) => (t.id === e.task.id ? e.task : t)) } : prev));
      }
    });
    return () => {
      live = false;
      off();
    };
  }, [planId, notify]);

  const run = useCallback(
    async (key: string, fn: () => Promise<void>) => {
      setBusy(key);
      try {
        await fn();
      } catch (err) {
        notify(errorText(err), "error");
      } finally {
        setBusy(null);
      }
    },
    [notify],
  );

  if (missing) return null;
  if (!plan) return null;
  const pending = plan.status === "pending";
  const active = agents.filter((a) => a.status === "active");
  const agentName = (t: Task) => t.agentName ?? agents.find((a) => a.id === t.agentId)?.name ?? null;

  const startEdit = (t: Task) => setEdit({ taskId: t.id, title: t.title, brief: t.brief, agentId: t.agentId ?? "", dueDate: t.dueDate ?? "" });

  const saveEdit = () =>
    edit &&
    run("save", async () => {
      const base = plan.tasks.find((t) => t.id === edit.taskId);
      if (!edit.title.trim()) throw new Error("A task needs a title.");
      const next = await window.growmos.plans.update({
        id: plan.id,
        tasks: [
          {
            id: edit.taskId,
            title: edit.title.trim(),
            brief: edit.brief,
            ...(edit.agentId !== (base?.agentId ?? "") ? { agentId: edit.agentId || null } : {}),
            dueDate: edit.dueDate || null,
          },
        ],
      });
      setPlan(next);
      setEdit(null);
      notify("Task saved");
    });

  const remove = (t: Task) =>
    run(`rm-${t.id}`, async () => {
      setPlan(await window.growmos.plans.update({ id: plan.id, tasks: [{ id: t.id, remove: true }] }));
      setEdit(null);
      notify("Task removed");
    });

  const createAgent = (t: Task) =>
    run(`ag-${t.id}`, async () => {
      const agent = await window.growmos.tasks.createSuggestedAgent(t.id);
      const fresh = await window.growmos.plans.get(plan.id);
      if (fresh) setPlan(fresh);
      onAgentsChanged?.();
      notify(`${agent.name} created`);
    });

  const approve = () =>
    run("approve", async () => {
      setPlan(await window.growmos.plans.approve(plan.id));
      notify("Plan approved");
    });
  const reject = () =>
    run("reject", async () => {
      setPlan(await window.growmos.plans.reject(plan.id));
      notify("Plan rejected");
    });

  return (
    <section className={s.card} aria-label="Plan">
      <div className={s.head}>
        <span className={s.icon}>
          <TaskListLtr20Regular />
        </span>
        <Text className={s.summary} weight="semibold">
          {plan.summary || "Plan"}
        </Text>
        {pending ? (
          <Badge appearance="tint" color="warning" shape="rounded">
            Needs approval
          </Badge>
        ) : (
          <Badge appearance="tint" color={plan.status === "approved" ? "success" : "subtle"} shape="rounded">
            {plan.status === "approved" ? "Approved" : "Rejected"}
          </Badge>
        )}
      </div>

      {plan.tasks.map((t) => {
        const name = agentName(t);
        const chips = (
          <>
            {pending ? (
              name ? (
                <span className={s.agent}>
                  <Bot20Regular /> {name}
                </span>
              ) : (
                <Badge appearance="tint" color="severe" shape="rounded">
                  Needs agent
                </Badge>
              )
            ) : (
              <>
                {name && (
                  <span className={s.agent}>
                    <Bot20Regular /> {name}
                  </span>
                )}
                <StatusChip status={t.status} />
              </>
            )}
            <DueChip task={t} />
          </>
        );
        if (!pending) {
          return (
            <button key={t.id} className={s.rowButton} onClick={() => openTask(t.id)} aria-label={`Open task ${t.title}`}>
              <span className={s.title}>{t.title}</span>
              {chips}
              <ChevronRight16Regular />
            </button>
          );
        }
        const editing = edit?.taskId === t.id;
        return (
          <div key={t.id}>
            <div className={s.row} role="group" aria-label={t.title}>
              <span className={s.title}>{t.title}</span>
              {chips}
              {!t.agentId && t.suggestedAgent && (
                <Button
                  size="small"
                  appearance="outline"
                  icon={busy === `ag-${t.id}` ? <Spinner size="tiny" /> : <BotAdd20Regular />}
                  disabled={busy !== null}
                  onClick={() => void createAgent(t)}
                >
                  {`Create ${t.suggestedAgent.name}`}
                </Button>
              )}
              <Tooltip content="Edit" relationship="label">
                <Button size="small" appearance="subtle" icon={<Edit20Regular />} onClick={() => (editing ? setEdit(null) : startEdit(t))} />
              </Tooltip>
              <Tooltip content="Remove" relationship="label">
                <Button
                  size="small"
                  appearance="subtle"
                  icon={busy === `rm-${t.id}` ? <Spinner size="tiny" /> : <Delete20Regular />}
                  disabled={busy !== null}
                  onClick={() => void remove(t)}
                />
              </Tooltip>
            </div>
            {editing && edit && (
              <div className={s.editor}>
                <Field label="Title">
                  <Input value={edit.title} onChange={(_, d) => setEdit({ ...edit, title: d.value })} />
                </Field>
                <Field label="Brief">
                  <Textarea rows={3} resize="vertical" value={edit.brief} onChange={(_, d) => setEdit({ ...edit, brief: d.value })} />
                </Field>
                <div className={s.editorRow}>
                  <Field label="Agent" style={{ flex: "1 1 180px" }}>
                    <Select value={edit.agentId} onChange={(_, d) => setEdit({ ...edit, agentId: d.value })}>
                      <option value="">No agent</option>
                      {active.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Due" style={{ flex: "1 1 160px" }}>
                    <Input type="date" value={edit.dueDate} onChange={(_, d) => setEdit({ ...edit, dueDate: d.value })} />
                  </Field>
                </div>
                <div className={s.editorRow}>
                  <Button size="small" appearance="primary" icon={busy === "save" ? <Spinner size="tiny" /> : <Checkmark20Regular />} disabled={busy !== null} onClick={() => void saveEdit()}>
                    Save task
                  </Button>
                  <Button size="small" onClick={() => setEdit(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {pending && (
        <div className={s.actions}>
          <Button
            appearance="subtle"
            icon={busy === "reject" ? <Spinner size="tiny" /> : <Dismiss20Regular />}
            disabled={busy !== null}
            onClick={() => void reject()}
          >
            Reject
          </Button>
          <Button
            appearance="primary"
            icon={busy === "approve" ? <Spinner size="tiny" /> : <Checkmark20Regular />}
            disabled={busy !== null}
            onClick={() => void approve()}
          >
            Approve
          </Button>
        </div>
      )}
    </section>
  );
}
