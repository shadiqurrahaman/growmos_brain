import { Badge, type BadgeProps } from "@fluentui/react-components";
import { CalendarLtr16Regular } from "@fluentui/react-icons";
import type { Task, TaskStatus } from "@growmos/shared";

const STATUS: Record<TaskStatus, { label: string; color: BadgeProps["color"] }> = {
  draft: { label: "Draft", color: "subtle" },
  queued: { label: "Queued", color: "informative" },
  working: { label: "Working", color: "brand" },
  review: { label: "Ready for review", color: "warning" },
  done: { label: "Done", color: "success" },
  needs_agent: { label: "Needs agent", color: "severe" },
  failed: { label: "Failed", color: "danger" },
  cancelled: { label: "Cancelled", color: "subtle" },
};

export function statusLabel(status: TaskStatus): string {
  return STATUS[status].label;
}

export function StatusChip({ status }: { status: TaskStatus }) {
  const st = STATUS[status];
  return (
    <Badge appearance="tint" color={st.color} shape="rounded">
      {st.label}
    </Badge>
  );
}

/** "2026-12-24" -> "24 Dec" (local, no time zone shifts). */
export function formatDue(due: string): string {
  const [y, m, d] = due.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function overdue(task: Pick<Task, "dueDate" | "status">): boolean {
  if (!task.dueDate || task.status === "done" || task.status === "cancelled") return false;
  const today = new Date();
  const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  return task.dueDate < iso;
}

export function DueChip({ task }: { task: Pick<Task, "dueDate" | "status"> }) {
  if (!task.dueDate) return null;
  return (
    <Badge appearance="outline" color={overdue(task) ? "danger" : "informative"} shape="rounded" icon={<CalendarLtr16Regular />}>
      {formatDue(task.dueDate)}
    </Badge>
  );
}

/** Replaces or adds a task in a list (used for live updates), newest update first. */
export function upsertTask(list: Task[], task: Task): Task[] {
  const next = list.some((t) => t.id === task.id) ? list.map((t) => (t.id === task.id ? task : t)) : [task, ...list];
  return next.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
