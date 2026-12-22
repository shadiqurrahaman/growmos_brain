import {
  makeStyles,
  mergeClasses,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Tag,
  Text,
  ToggleButton,
  tokens,
} from "@fluentui/react-components";
import { TaskListLtr24Regular } from "@fluentui/react-icons";
import type { Agent, Task, TaskStatus } from "@growmos/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { errorText, useNotify } from "../components/notify";
import { DueChip, StatusChip, upsertTask } from "../components/taskUi";
import { TaskDrawer } from "../components/TaskDrawer";
import { timeAgo } from "../time";

const FILTERS: { id: string; label: string; statuses: TaskStatus[] | null }[] = [
  { id: "all", label: "All", statuses: null },
  { id: "working", label: "Working", statuses: ["queued", "working"] },
  { id: "review", label: "Ready for review", statuses: ["review"] },
  { id: "done", label: "Done", statuses: ["done"] },
  { id: "failed", label: "Failed", statuses: ["failed", "cancelled"] },
  { id: "needs_agent", label: "Needs agent", statuses: ["needs_agent"] },
];

const useStyles = makeStyles({
  page: { display: "flex", flexDirection: "column", gap: "14px", maxWidth: "1200px" },
  chips: { display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" },
  card: {
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    overflow: "hidden",
  },
  chipOn: { background: "#ebf3fc", color: "#0f548c", fontWeight: 600, ":hover": { background: "#ebf3fc", color: "#0f548c" } },
  row: {
    cursor: "pointer",
    ":hover": { background: "#f5faff" },
    ":focus-visible": { outline: `2px solid #0f6cbd`, outlineOffset: "-2px" },
  },
  selected: { background: "#ebf3fc", boxShadow: "inset 3px 0 0 #0f6cbd" },
  titleCell: { fontWeight: 600, overflowWrap: "anywhere" },
  time: { color: tokens.colorNeutralForeground3, fontSize: "13px" },
  empty: {
    padding: "40px 24px",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "10px",
    color: tokens.colorNeutralForeground3,
  },
});

export function TasksPage({
  toasterId,
  initialFilter,
  agentId,
  clearAgent,
}: {
  toasterId: string;
  initialFilter: string;
  /** When set, only this agent's tasks are listed. */
  agentId: string | null;
  clearAgent: () => void;
}) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [filter, setFilter] = useState(FILTERS.some((f) => f.id === initialFilter) ? initialFilter : "all");
  const [open, setOpen] = useState<string | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);

  const load = useCallback(() => {
    window.growmos.tasks
      .list(agentId ? { agentId } : undefined)
      .then((l) => setTasks([...l].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))))
      .catch((err: unknown) => {
        notify(errorText(err), "error");
        setTasks((prev) => prev ?? []);
      });
  }, [agentId, notify]);

  useEffect(() => {
    load();
    window.growmos.agents
      .list()
      .then(setAgents)
      .catch((err: unknown) => notify(errorText(err), "error"));
    return window.growmos.tasks.onEvent((e) => {
      if (e.type === "task") {
        if (agentId && e.task.agentId !== agentId) return;
        setTasks((prev) => (prev ? upsertTask(prev, e.task) : prev));
      } else load();
    });
  }, [load, notify, agentId]);

  const shown = useMemo(() => {
    const f = FILTERS.find((x) => x.id === filter);
    return (tasks ?? []).filter((t) => !f?.statuses || f.statuses.includes(t.status));
  }, [tasks, filter]);

  if (!tasks) return null;
  const agentName = agentId ? agents.find((a) => a.id === agentId)?.name : null;

  return (
    <div className={s.page}>
      <Text as="h1" size={600} weight="semibold">
        Tasks
      </Text>
      <div className={s.chips} role="group" aria-label="Filter">
        {FILTERS.map((f) => (
          <ToggleButton key={f.id} className={filter === f.id ? s.chipOn : undefined} size="small" shape="circular" checked={filter === f.id} onClick={() => setFilter(f.id)}>
            {f.label}
          </ToggleButton>
        ))}
        {agentId && (
          <Tag dismissible dismissIcon={{ "aria-label": "Show all agents" }} onClick={clearAgent} as="button" size="small">
            {agentName ?? "Agent"}
          </Tag>
        )}
      </div>

      <div className={s.card}>
        {shown.length === 0 ? (
          <div className={s.empty}>
            <TaskListLtr24Regular />
            <Text>No tasks here</Text>
          </div>
        ) : (
          <Table aria-label="Tasks">
            <TableHeader>
              <TableRow>
                <TableHeaderCell>Task</TableHeaderCell>
                <TableHeaderCell>Agent</TableHeaderCell>
                <TableHeaderCell>Status</TableHeaderCell>
                <TableHeaderCell>Due</TableHeaderCell>
                <TableHeaderCell>Updated</TableHeaderCell>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((t) => (
                <TableRow
                  key={t.id}
                  className={mergeClasses(s.row, open === t.id && s.selected)}
                  tabIndex={0}
                  aria-label={`Open task ${t.title}`}
                  onClick={() => setOpen(t.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setOpen(t.id);
                    }
                  }}
                >
                  <TableCell className={s.titleCell}>{t.title}</TableCell>
                  <TableCell>{t.agentName ?? "-"}</TableCell>
                  <TableCell>
                    <StatusChip status={t.status} />
                  </TableCell>
                  <TableCell>
                    <DueChip task={t} />
                  </TableCell>
                  <TableCell className={s.time}>{timeAgo(t.updatedAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      <ErrorBoundary fallback={null}>
        <TaskDrawer taskId={open} toasterId={toasterId} onClose={() => setOpen(null)} onAgentsChanged={() => window.growmos.agents.list().then(setAgents, () => {})} />
      </ErrorBoundary>
    </div>
  );
}
