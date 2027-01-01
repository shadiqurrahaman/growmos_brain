import { randomUUID } from "node:crypto";
import { streamText } from "ai";
import type {
  Agent,
  Plan,
  PlanStatus,
  PlanTaskEdit,
  SuggestedAgent,
  Task,
  TaskDetail,
  TaskLogEntry,
  TaskResult,
  TasksEvent,
  TaskStatus,
  WaitingCount,
} from "@growmos/shared";
import type { AgentStore } from "./agents";
import { providerOf, toUserError, type AiService } from "./ai";
import { tx, type Db } from "./db";
import { TASK_RUN } from "./fakeModel";
import { UserError, type KnowledgeStore } from "./knowledge";
import { endOfTurn, NO_TOOLS, textOf, TOOL_LOOP, type ToolProvider } from "./tools";
import { buildSystemPrompt, NO_OWNER, NO_SETUP, stripFences, type OwnerContext, type PromptKnowledge, type SetupContext } from "./prompt";

/** At most this many tasks run at once, and only one per agent. */
export const MAX_RUNNING = 2;
const MAX_PLAN_TASKS = 12;
const LIMITS = { summary: 600, title: 120, brief: 4_000, feedback: 4_000, suggestName: 80, suggestJob: 2_000, suggestInstructions: 5_000, item: 300 };
const KNOWLEDGE_HITS = 6;
const PREVIOUS_RESULT_CHARS = 20_000;
const SAVE_EVERY_MS = 1_000;
const now = () => new Date().toISOString();

const cut = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\r\n/g, "\n").trim().slice(0, max).trim() : "");

/** YYYY-MM-DD when the text starts with a real calendar date, else null. */
export function cleanDue(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(v.trim());
  if (!m) return null;
  const d = new Date(`${m[1]}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== m[1] ? null : m[1];
}

type TaskRow = {
  id: string;
  plan_id: string;
  title: string;
  brief: string;
  agent_id: string | null;
  agent_name: string | null;
  suggested_agent: string | null;
  due_date: string | null;
  status: TaskStatus;
  error: string | null;
  attempts: number;
  feedback: string | null;
  result_count: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
};

const TASK_SQL = `SELECT t.*, a.name AS agent_name,
  (SELECT count(*) FROM task_results r WHERE r.task_id = t.id AND r.complete = 1) AS result_count
  FROM tasks t LEFT JOIN agents a ON a.id = t.agent_id`;

type PlanRow = { id: string; chat_id: string; message_id: string; summary: string; status: PlanStatus; created_at: string; resolved_at: string | null };

function toTask(r: TaskRow): Task {
  return {
    id: r.id,
    planId: r.plan_id,
    title: r.title,
    brief: r.brief,
    agentId: r.agent_id,
    agentName: r.agent_name,
    suggestedAgent: r.suggested_agent ? (JSON.parse(r.suggested_agent) as SuggestedAgent) : null,
    dueDate: r.due_date,
    status: r.status,
    error: r.error,
    attempts: r.attempts,
    resultCount: r.result_count,
    createdAt: r.created_at,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    updatedAt: r.updated_at,
  };
}

/** A tidy suggested agent; missing parts are filled from the task so a one-click create always works. */
function cleanSuggested(raw: unknown, title: string, brief: string): SuggestedAgent {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const never = Array.isArray(o.never) ? o.never.map((x) => cut(x, LIMITS.item)).filter(Boolean).slice(0, 20) : [];
  return {
    name: cut(o.name, LIMITS.suggestName) || cut(title, 40) || "New agent",
    job: cut(o.job, LIMITS.suggestJob) || cut(brief, 600) || cut(title, 200),
    never,
    instructions: cut(o.instructions, LIMITS.suggestInstructions),
  };
}

/** Plans, tasks, the update log and the background runner that lets agents work approved tasks. */
export class TaskService {
  /** Called for every change; the IPC layer forwards it to the window. */
  onEvent: (event: TasksEvent) => void = () => {};
  private running = new Map<string, { agentId: string; controller: AbortController; done: Promise<void> }>();
  private stopping = false;
  /** The owner's profile summary for the prompt; set by the interview service. */
  ownerContext: () => OwnerContext = () => NO_OWNER;
  /** The plugin setup answers of an agent; set by the plugin service. */
  pluginSetup: (agentId: string) => SetupContext = () => NO_SETUP;
  private taskListeners: (() => void)[] = [];
  /** What each plugin has waiting for the owner, by plugin id; set at start-up. */
  pluginWaiting: () => Record<string, number> = () => ({});
  /** The agent's tools for one run; set by the tool service. */
  toolbox: ToolProvider = NO_TOOLS;

  /** Calls `fn` after a task changes (besides onEvent, which feeds the window). */
  onTaskChange(fn: () => void) {
    this.taskListeners.push(fn);
  }

  constructor(
    private db: Db,
    private agents: AgentStore,
    private store: KnowledgeStore,
    private ai: AiService,
  ) {
    agents.onArchive((agentId, why) => this.cancelAgentWork(agentId, why));
  }

  /** Cancels an archived agent's queued and working tasks (retry works after a restore). Results in review stay. */
  private cancelAgentWork(agentId: string, why: string) {
    // Waiting tasks first, so nothing starts in the place of the one being stopped.
    for (const status of ["queued", "working"] as const) {
      for (const t of this.list({ agentId, status })) this.cancel(t.id, `${status === "working" ? "Stopped" : "Cancelled"}: ${why}`);
    }
  }

  /** Start-up: tasks that were working when the app closed go back to the queue, then the runner starts. */
  start() {
    this.db.prepare("DELETE FROM task_results WHERE complete = 0").run();
    this.db.prepare("UPDATE tasks SET status = 'queued', updated_at = ? WHERE status = 'working'").run(now());
    this.kick();
  }

  // ── Plans ───────────────────────────────────────────────────────────────

  /** Stores a plan the master proposed. `raw` is the tool input; anything unusable is tidied or refused. */
  createPlan(input: { chatId: string; messageId: string; raw: unknown }): Plan {
    let parsed: unknown = input.raw;
    if (typeof parsed === "string") {
      try {
        parsed = JSON.parse(parsed);
      } catch {
        parsed = null;
      }
    }
    const raw = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
    const summary = cut(raw.summary, LIMITS.summary);
    // More than the limit: keep the first ones rather than lose the whole plan.
    const list = (Array.isArray(raw.tasks) ? raw.tasks : []).slice(0, MAX_PLAN_TASKS);
    if (!list.length) throw new UserError("The plan had no tasks.");
    const active = new Map(this.agents.list().map((a) => [a.id, a]));
    const byName = new Map(this.agents.list().map((a) => [a.name.trim().toLowerCase(), a]));

    const id = randomUUID();
    const at = now();
    tx(this.db, () => {
      this.db
        .prepare("INSERT INTO plans (id, chat_id, message_id, summary, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)")
        .run(id, input.chatId, input.messageId, summary || "A plan", at);
      list.forEach((item, position) => {
        const t = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
        const title = cut(t.title, LIMITS.title);
        const brief = cut(t.brief, LIMITS.brief);
        if (!title || !brief) throw new UserError("A task in the plan had no title or no description.");
        // The model may give the agent's name instead of its id.
        const given = typeof t.agentId === "string" ? t.agentId.trim() : "";
        let agentId: string | null = active.has(given) ? given : (byName.get(given.toLowerCase())?.id ?? null);
        // A suggestion for an agent that already exists (same name) just uses that agent.
        const wanted = t.suggestedAgent && typeof t.suggestedAgent === "object" ? cut((t.suggestedAgent as Record<string, unknown>).name, LIMITS.suggestName) : "";
        if (!agentId && wanted) agentId = byName.get(wanted.toLowerCase())?.id ?? null;
        // No fitting agent: keep a drafted one so the owner can create it with one click.
        const suggested = agentId ? null : cleanSuggested(t.suggestedAgent, title, brief);
        const taskId = randomUUID();
        this.db
          .prepare(
            `INSERT INTO tasks (id, plan_id, title, brief, agent_id, suggested_agent, due_date, status, position, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`,
          )
          .run(taskId, id, title, brief, agentId, suggested ? JSON.stringify(suggested) : null, cleanDue(t.due), position, at, at);
        this.log(taskId, "planned", agentId ? `Planned for ${active.get(agentId)!.name}` : "Planned, no agent fits yet", at);
      });
    });
    this.emitPlan(id);
    return this.requirePlan(id);
  }

  getPlan(id: string): Plan | null {
    const row = this.db.prepare("SELECT * FROM plans WHERE id = ?").get(id) as PlanRow | undefined;
    return row ? this.toPlan(row) : null;
  }

  listPlans(opts: { status?: PlanStatus } = {}): Plan[] {
    const rows = (
      opts.status
        ? this.db.prepare("SELECT * FROM plans WHERE status = ? ORDER BY created_at DESC").all(opts.status)
        : this.db.prepare("SELECT * FROM plans ORDER BY created_at DESC").all()
    ) as PlanRow[];
    return rows.map((r) => this.toPlan(r));
  }

  /** Edits a plan that is still waiting for approval. */
  updatePlan(input: { id: string; summary?: string; tasks?: PlanTaskEdit[] }): Plan {
    const plan = this.requirePending(input.id);
    const at = now();
    tx(this.db, () => {
      if (input.summary !== undefined) {
        const summary = cut(input.summary, LIMITS.summary);
        if (!summary) throw new UserError("The plan summary can't be empty.");
        this.db.prepare("UPDATE plans SET summary = ? WHERE id = ?").run(summary, plan.id);
      }
      for (const edit of input.tasks ?? []) {
        const row = this.db.prepare(`${TASK_SQL} WHERE t.id = ? AND t.plan_id = ?`).get(edit.id, plan.id) as TaskRow | undefined;
        if (!row) throw new UserError("That task isn't in this plan.");
        if (edit.remove) {
          const left = this.db.prepare("SELECT count(*) AS n FROM tasks WHERE plan_id = ? AND status != 'cancelled'").get(plan.id) as { n: number };
          if (left.n <= 1) throw new UserError("A plan needs at least one task. Reject the plan instead.");
          this.db.prepare("DELETE FROM tasks WHERE id = ?").run(row.id);
          continue;
        }
        let title = row.title;
        let brief = row.brief;
        if (edit.title !== undefined) {
          title = cut(edit.title, LIMITS.title);
          if (!title) throw new UserError("A task needs a title.");
        }
        if (edit.brief !== undefined) {
          brief = cut(edit.brief, LIMITS.brief);
          if (!brief) throw new UserError("A task needs a description.");
        }
        let agentId = row.agent_id;
        let suggested = row.suggested_agent;
        if (edit.agentId !== undefined) {
          if (edit.agentId === null) {
            agentId = null;
            suggested = suggested ?? JSON.stringify(cleanSuggested(null, title, brief));
          } else {
            this.activeAgent(edit.agentId);
            agentId = edit.agentId;
            suggested = null;
          }
        }
        const due = edit.dueDate === undefined ? row.due_date : cleanDue(edit.dueDate);
        this.db
          .prepare("UPDATE tasks SET title = ?, brief = ?, agent_id = ?, suggested_agent = ?, due_date = ?, updated_at = ? WHERE id = ?")
          .run(title, brief, agentId, suggested, due, at, row.id);
      }
    });
    this.emitPlan(plan.id);
    return this.requirePlan(plan.id);
  }

  /** Tasks with an agent are queued (and start); the others wait as needs_agent. */
  approvePlan(id: string): Plan {
    const plan = this.requirePending(id);
    const at = now();
    tx(this.db, () => {
      this.db.prepare("UPDATE plans SET status = 'approved', resolved_at = ? WHERE id = ?").run(at, plan.id);
      const rows = this.db.prepare("SELECT id, title, brief, agent_id, suggested_agent FROM tasks WHERE plan_id = ? AND status = 'draft'").all(plan.id) as {
        id: string;
        title: string;
        brief: string;
        agent_id: string | null;
        suggested_agent: string | null;
      }[];
      for (const r of rows) {
        // An agent archived since the plan was drafted no longer counts: the task waits for another agent.
        let agentId = r.agent_id;
        let suggested = r.suggested_agent;
        const agent = agentId ? this.agents.get(agentId) : null;
        if (agentId && (!agent || agent.status !== "active")) {
          agentId = null;
          suggested = JSON.stringify(cleanSuggested(null, r.title, r.brief));
        }
        // Its suggested agent may exist by now: use it.
        if (!agentId && suggested) {
          const same = this.findActiveByName((JSON.parse(suggested) as SuggestedAgent).name);
          if (same) (agentId = same.id), (suggested = null);
        }
        const status: TaskStatus = agentId ? "queued" : "needs_agent";
        this.db.prepare("UPDATE tasks SET status = ?, agent_id = ?, suggested_agent = ?, updated_at = ? WHERE id = ?").run(status, agentId, suggested, at, r.id);
        this.log(r.id, "approved", agentId ? "Approved, waiting to start" : "Approved, waiting for an agent", at);
      }
    });
    this.emitPlan(plan.id);
    for (const t of this.planTasks(plan.id)) this.emitTask(t.id);
    this.kick();
    return this.requirePlan(plan.id);
  }

  rejectPlan(id: string): Plan {
    const plan = this.requirePending(id);
    const at = now();
    tx(this.db, () => {
      this.db.prepare("UPDATE plans SET status = 'rejected', resolved_at = ? WHERE id = ?").run(at, plan.id);
      const rows = this.db.prepare("SELECT id FROM tasks WHERE plan_id = ? AND status = 'draft'").all(plan.id) as { id: string }[];
      for (const r of rows) {
        this.db.prepare("UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE id = ?").run(at, r.id);
        this.log(r.id, "cancelled", "The plan was rejected", at);
      }
    });
    this.emitPlan(plan.id);
    for (const t of this.planTasks(plan.id)) this.emitTask(t.id);
    return this.requirePlan(plan.id);
  }

  // ── Tasks ───────────────────────────────────────────────────────────────

  list(opts: { status?: TaskStatus | TaskStatus[]; agentId?: string; planId?: string } = {}): Task[] {
    const where: string[] = [];
    const args: string[] = [];
    if (opts.status) {
      const s = Array.isArray(opts.status) ? opts.status : [opts.status];
      if (s.length) {
        where.push(`t.status IN (${s.map(() => "?").join(",")})`);
        args.push(...s);
      }
    }
    if (opts.agentId) (where.push("t.agent_id = ?"), args.push(opts.agentId));
    if (opts.planId) (where.push("t.plan_id = ?"), args.push(opts.planId));
    const rows = this.db
      .prepare(`${TASK_SQL} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY t.updated_at DESC, t.position`)
      .all(...args) as TaskRow[];
    return rows.map(toTask);
  }

  get(id: string): TaskDetail | null {
    const row = this.row(id);
    if (!row) return null;
    const results = (
      this.db.prepare("SELECT * FROM task_results WHERE task_id = ? AND complete = 1 ORDER BY version").all(id) as Record<string, unknown>[]
    ).map(toResult);
    const events = (this.db.prepare("SELECT * FROM task_events WHERE task_id = ? ORDER BY id").all(id) as Record<string, unknown>[]).map(toLog);
    const partial = this.db.prepare("SELECT content FROM task_results WHERE task_id = ? AND complete = 0").get(id) as { content: string } | undefined;
    return { ...toTask(row), results, events, partialContent: row.status === "working" ? (partial?.content ?? "") : null, pendingFeedback: row.feedback };
  }

  accept(id: string): Task {
    const row = this.requireTask(id);
    if (row.status !== "review") throw new UserError("This task isn't waiting for your review.");
    this.setStatus(id, "done", { finished: true });
    this.log(id, "accepted", "Result accepted");
    return this.emitTask(id);
  }

  sendBack(id: string, feedback: string): Task {
    const row = this.requireTask(id);
    if (row.status !== "review") throw new UserError("This task isn't waiting for your review.");
    const text = cut(feedback, LIMITS.feedback);
    if (!text) throw new UserError("Write what should change first.");
    // Queuing it would only make it fail and lose the result that waits for review.
    if (row.agent_id && this.agents.get(row.agent_id)?.status === "archived") {
      throw new UserError("This agent is turned off. Turn it on or restore it, then send the task back.");
    }
    this.db.prepare("UPDATE tasks SET feedback = ? WHERE id = ?").run(text, id);
    this.setStatus(id, "queued");
    this.log(id, "sent_back", `Sent back: ${text.slice(0, 200)}`);
    this.emitTask(id);
    this.kick();
    return toTask(this.requireTask(id));
  }

  retry(id: string): Task {
    const row = this.requireTask(id);
    if (row.status !== "failed" && row.status !== "cancelled") throw new UserError("Only a failed or cancelled task can be retried.");
    if (!row.agent_id) throw new UserError("Give this task an agent first.");
    if (this.agents.get(row.agent_id)?.status === "archived") {
      throw new UserError("This agent is turned off. Turn it on or restore it, then try the task again.");
    }
    if (this.planStatus(row.plan_id) !== "approved") throw new UserError("Approve the plan first.");
    this.db.prepare("UPDATE tasks SET error = NULL WHERE id = ?").run(id);
    this.setStatus(id, "queued");
    this.log(id, "retried", "Tried again");
    this.emitTask(id);
    this.kick();
    return toTask(this.requireTask(id));
  }

  /** `why` replaces the line in the update log. */
  cancel(id: string, why?: string): Task {
    const row = this.requireTask(id);
    if (!["queued", "working", "needs_agent"].includes(row.status)) throw new UserError("This task can't be cancelled now.");
    const wasRunning = this.running.get(id);
    this.setStatus(id, "cancelled", { finished: true });
    this.log(id, "cancelled", why ?? (wasRunning ? "Stopped by you" : "Cancelled by you"));
    wasRunning?.controller.abort();
    return this.emitTask(id);
  }

  /** Gives a task without an agent an existing one. Queued at once when its plan is approved. */
  assign(id: string, agentId: string): Task {
    const row = this.requireTask(id);
    if (!this.canReassign(row)) throw new UserError("This task already has its agent.");
    const agent = this.activeAgent(agentId);
    this.db.prepare("UPDATE tasks SET agent_id = ?, suggested_agent = NULL, error = NULL WHERE id = ?").run(agentId, id);
    if (row.status !== "draft") {
      this.setStatus(id, "queued");
      this.log(id, "assigned", `Given to ${agent.name}`);
    } else {
      this.setStatus(id, "draft");
    }
    this.emitTask(id);
    this.kick();
    return toTask(this.requireTask(id));
  }

  /** Creates the agent the master suggested (with its own table) and gives it the task. */
  createSuggestedAgent(id: string): Agent {
    const row = this.requireTask(id);
    if (!this.canReassign(row)) throw new UserError("This task already has its agent.");
    // A failed or cancelled task has no stored suggestion: draft one from the task.
    const reassign = row.status === "failed" || row.status === "cancelled";
    const s = row.suggested_agent ? (JSON.parse(row.suggested_agent) as SuggestedAgent) : reassign ? cleanSuggested(null, row.title, row.brief) : null;
    if (!s) throw new UserError("This task has no suggested agent.");
    // The agent may exist by now (another task of the plan made it): use it, never a duplicate.
    const existing = this.findActiveByName(s.name);
    const agent = existing ?? this.agents.create({ name: s.name, card: { job: s.job, never: s.never, instructions: s.instructions } });
    this.assign(id, agent.id);
    // Other tasks of the same plan waiting for an agent of that name get it too.
    const others = this.db
      .prepare("SELECT id, suggested_agent FROM tasks WHERE plan_id = ? AND id != ? AND agent_id IS NULL AND status IN ('draft', 'needs_agent') AND suggested_agent IS NOT NULL")
      .all(row.plan_id, id) as { id: string; suggested_agent: string }[];
    for (const o of others) {
      if ((JSON.parse(o.suggested_agent) as SuggestedAgent).name.trim().toLowerCase() === agent.name.trim().toLowerCase()) this.assign(o.id, agent.id);
    }
    return agent;
  }

  waitingCount(): WaitingCount {
    const n = (sql: string) => (this.db.prepare(sql).get() as { n: number }).n;
    const plans = n("SELECT count(*) AS n FROM plans WHERE status = 'pending'");
    const reviews = n("SELECT count(*) AS n FROM tasks WHERE status = 'review'");
    const suggestions = n("SELECT count(*) AS n FROM suggestions WHERE status = 'pending'");
    // Only what the owner can act on now: nothing of a turned-off agent.
    const actions = n("SELECT count(*) AS n FROM action_cards c JOIN agents a ON a.id = c.agent_id WHERE c.status = 'proposed' AND a.status = 'active'");
    const plugins = Object.fromEntries(Object.entries(this.pluginWaiting()).filter(([, count]) => count > 0));
    const theirs = Object.values(plugins).reduce((sum, count) => sum + count, 0);
    return { plans, reviews, suggestions, actions, plugins, total: plans + reviews + suggestions + actions + theirs };
  }

  /** The most recent update-log lines of all tasks, newest first (the master reads these). */
  recentLog(limit: number): (TaskLogEntry & { title: string })[] {
    const rows = this.db
      .prepare("SELECT e.*, t.title AS title FROM task_events e JOIN tasks t ON t.id = e.task_id ORDER BY e.id DESC LIMIT ?")
      .all(limit) as (Record<string, unknown> & { title: string })[];
    return rows.map((r) => ({ ...toLog(r), title: r.title }));
  }

  // ── Runner ──────────────────────────────────────────────────────────────

  hasRunning(): boolean {
    return this.running.size > 0;
  }

  /** Starts queued tasks while there is room: one per agent, MAX_RUNNING overall. */
  kick() {
    if (this.stopping) return;
    const queued = this.db
      .prepare("SELECT id, agent_id FROM tasks WHERE status = 'queued' AND agent_id IS NOT NULL ORDER BY created_at, position")
      .all() as { id: string; agent_id: string }[];
    for (const q of queued) {
      if (this.running.size >= MAX_RUNNING) break;
      if ([...this.running.values()].some((r) => r.agentId === q.agent_id)) continue;
      this.startRun(q.id, q.agent_id);
    }
  }

  /** Resolves when nothing is running and nothing can start (tests). */
  async whenIdle() {
    for (;;) {
      const pending = [...this.running.values()].map((r) => r.done);
      if (!pending.length) return;
      await Promise.allSettled(pending);
    }
  }

  /** Stops every running task (they return to the queue for the next start) and waits for them. Used on quit. */
  async stopAll() {
    this.stopping = true;
    const pending = [...this.running.values()].map((r) => r.done);
    for (const r of this.running.values()) r.controller.abort();
    await Promise.allSettled(pending);
  }

  private startRun(id: string, agentId: string) {
    const controller = new AbortController();
    this.db.prepare("UPDATE tasks SET attempts = attempts + 1, started_at = ?, finished_at = NULL WHERE id = ?").run(now(), id);
    this.setStatus(id, "working");
    this.log(id, "started", "Started working");
    this.emitTask(id);
    const done = this.run(id, controller.signal)
      .catch((err) => console.error("[tasks] run failed", err))
      .finally(() => {
        this.running.delete(id);
        this.kick();
      });
    this.running.set(id, { agentId, controller, done });
  }

  private async run(id: string, signal: AbortSignal) {
    let content = "";
    let tokensIn = 0;
    let tokensOut = 0;
    let streamError: unknown = null;
    let modelId = "";
    let version = 0;
    try {
      const row = this.requireTask(id);
      const agent = row.agent_id ? this.agents.get(row.agent_id) : null;
      if (!agent) throw new UserError("That agent no longer exists.");
      if (agent.status !== "active") throw new UserError("This agent is archived. Restore it to run the task.");
      this.ai.assertReady();
      modelId = this.ai.resolveModelId(agent.card.model);
      const model = this.ai.getModel(modelId);

      const previous = this.db
        .prepare("SELECT version, content FROM task_results WHERE task_id = ? AND complete = 1 ORDER BY version DESC LIMIT 1")
        .get(id) as { version: number; content: string } | undefined;
      const feedback = row.feedback;
      const setup = this.pluginSetup(agent.id);
      // Setup answers have their own block in the prompt: never twice.
      const hits = await this.store.search(`${row.title}\n${row.brief}`, KNOWLEDGE_HITS, this.store.tableIdsByName(agent.card.knowledgeTables), {
        excludeIds: setup.entryIds,
      });
      const knowledge: PromptKnowledge[] = [];
      for (const hit of hits) {
        const entry = this.store.getEntry(hit.entryId);
        if (entry) knowledge.push({ tableName: hit.tableName, title: entry.title, content: entry.content });
      }

      const max = this.db.prepare("SELECT max(version) AS v FROM task_results WHERE task_id = ?").get(id) as { v: number | null };
      version = (max.v ?? 0) + 1;
      this.db.prepare("DELETE FROM task_results WHERE task_id = ? AND complete = 0").run(id);
      this.db
        .prepare("INSERT INTO task_results (task_id, version, content, model, feedback, complete, created_at) VALUES (?, ?, '', ?, ?, 0, ?)")
        .run(id, version, modelId, previous ? feedback : null, now());

      // Cards from an earlier run of this task are replaced by what this run proposes.
      const turn = this.toolbox(agent.id, { taskId: id });
      const result = streamText({
        model,
        ...(turn ? { tools: turn.tools, ...TOOL_LOOP } : {}),
        instructions: `${TASK_RUN}\n${buildSystemPrompt(agent.name, agent.card, knowledge, this.ownerContext(), setup.text)}${turn ? `\n\n${turn.prompt}` : ""}\n\n${TASK_RULES}`,
        messages: [{ role: "user", content: taskMessage(row, previous && feedback ? { content: previous.content, feedback } : null) }],
        abortSignal: signal,
        maxRetries: 1,
        onError: ({ error }) => {
          streamError = error;
        },
        onAbort: ({ steps }) => {
          for (const st of steps ?? []) {
            tokensIn += st.usage?.inputTokens ?? 0;
            tokensOut += st.usage?.outputTokens ?? 0;
          }
        },
        onFinish: ({ totalUsage }) => {
          tokensIn = totalUsage?.inputTokens ?? 0;
          tokensOut = totalUsage?.outputTokens ?? 0;
        },
      });
      let lastSave = Date.now();
      for await (const delta of textOf(result.stream)) {
        content += delta;
        if (Date.now() - lastSave >= SAVE_EVERY_MS) {
          lastSave = Date.now();
          this.db.prepare("UPDATE task_results SET content = ? WHERE task_id = ? AND version = ?").run(content, id, version);
          this.emitTask(id);
        }
      }
      ({ content, error: streamError } = endOfTurn(turn, content, streamError, signal.aborted));
    } catch (err) {
      if (!signal.aborted) streamError = streamError ?? err;
    }

    try {
      // Someone else (cancel) may have changed the task while it ran: then only clean up.
      const current = this.row(id);
      if (!current || current.status !== "working") {
        this.db.prepare("DELETE FROM task_results WHERE task_id = ? AND complete = 0").run(id);
        return;
      }
      if (!streamError && signal.aborted) {
        // The app is closing: the task goes back to the queue and runs again on the next start.
        this.db.prepare("DELETE FROM task_results WHERE task_id = ? AND complete = 0").run(id);
        this.setStatus(id, "queued");
        return;
      }
      let error: string | null = null;
      if (streamError) error = toUserError(streamError, modelId ? providerOf(modelId) : "openrouter").message;
      else if (!content.trim()) error = "The AI sent back an empty answer. Try again, or choose another model.";

      if (error) {
        this.db.prepare("DELETE FROM task_results WHERE task_id = ? AND complete = 0").run(id);
        this.db.prepare("UPDATE tasks SET error = ? WHERE id = ?").run(error, id);
        this.setStatus(id, "failed", { finished: true });
        this.log(id, "failed", `Failed: ${error}`);
      } else {
        tx(this.db, () => {
          this.db
            .prepare("UPDATE task_results SET content = ?, tokens_in = ?, tokens_out = ?, complete = 1, created_at = ? WHERE task_id = ? AND version = ?")
            .run(content, tokensIn, tokensOut, now(), id, version);
          this.db.prepare("UPDATE tasks SET error = NULL, feedback = NULL WHERE id = ?").run(id);
          this.setStatus(id, "review", { finished: true });
          this.log(id, "ready", version > 1 ? `New version ${version} is ready for review` : "Result is ready for review");
        });
      }
      this.emitTask(id);
    } catch (err) {
      console.error("[tasks] finishing a run failed", err);
      try {
        this.db.prepare("DELETE FROM task_results WHERE task_id = ? AND complete = 0").run(id);
        this.db.prepare("UPDATE tasks SET error = ? WHERE id = ?").run("Something went wrong. Please try again.", id);
        this.setStatus(id, "failed", { finished: true });
        this.log(id, "failed", "Failed: Something went wrong. Please try again.");
        this.emitTask(id);
      } catch (inner) {
        console.error("[tasks] could not mark the task failed", inner);
      }
    }
  }

  // ── Internals ───────────────────────────────────────────────────────────

  private row(id: string): TaskRow | undefined {
    return this.db.prepare(`${TASK_SQL} WHERE t.id = ?`).get(id) as TaskRow | undefined;
  }

  private findActiveByName(name: string): Agent | null {
    const n = name.trim().toLowerCase();
    return this.agents.list().find((a) => a.name.trim().toLowerCase() === n) ?? null;
  }

  /** Tasks that can be given another agent: not started yet, failed, or cancelled in an approved plan. */
  private canReassign(row: TaskRow): boolean {
    if (row.status === "draft" || row.status === "needs_agent" || row.status === "failed") return true;
    return row.status === "cancelled" && this.planStatus(row.plan_id) === "approved";
  }

  private requireTask(id: string): TaskRow {
    const row = this.row(id);
    if (!row) throw new UserError("That task no longer exists.");
    return row;
  }

  private requirePlan(id: string): Plan {
    const plan = this.getPlan(id);
    if (!plan) throw new UserError("That plan no longer exists.");
    return plan;
  }

  private requirePending(id: string): Plan {
    const plan = this.requirePlan(id);
    if (plan.status !== "pending") throw new UserError("This plan was already approved or rejected.");
    return plan;
  }

  private planStatus(planId: string): PlanStatus | null {
    const r = this.db.prepare("SELECT status FROM plans WHERE id = ?").get(planId) as { status: PlanStatus } | undefined;
    return r?.status ?? null;
  }

  private activeAgent(id: string): Agent {
    const agent = this.agents.get(id);
    if (!agent || agent.kind !== "agent") throw new UserError("That agent no longer exists.");
    if (agent.status !== "active") throw new UserError("That agent is archived. Restore it first.");
    return agent;
  }

  private planTasks(planId: string): Task[] {
    return (this.db.prepare(`${TASK_SQL} WHERE t.plan_id = ? ORDER BY t.position`).all(planId) as TaskRow[]).map(toTask);
  }

  private toPlan(r: PlanRow): Plan {
    return {
      id: r.id,
      chatId: r.chat_id,
      messageId: r.message_id,
      summary: r.summary,
      status: r.status,
      tasks: this.planTasks(r.id),
      createdAt: r.created_at,
      resolvedAt: r.resolved_at,
    };
  }

  private setStatus(id: string, status: TaskStatus, opts: { finished?: boolean } = {}) {
    const at = now();
    this.db.prepare(`UPDATE tasks SET status = ?, updated_at = ?${opts.finished ? ", finished_at = ?" : ""} WHERE id = ?`).run(...(opts.finished ? [status, at, at, id] : [status, at, id]));
  }

  private log(taskId: string, kind: string, text: string, at = now()) {
    this.db.prepare("INSERT INTO task_events (task_id, kind, text, created_at) VALUES (?, ?, ?, ?)").run(taskId, kind, text, at);
  }

  private emitTask(id: string): Task {
    const task = toTask(this.requireTask(id));
    this.onEvent({ type: "task", task, waiting: this.waitingCount().total });
    for (const fn of this.taskListeners) {
      try {
        fn();
      } catch (err) {
        console.error("[tasks] listener failed", err);
      }
    }
    return task;
  }

  private emitPlan(id: string) {
    this.onEvent({ type: "plan", plan: this.requirePlan(id), waiting: this.waitingCount().total });
  }
}

const TASK_RULES =
  "## This is a task\n" +
  "The master agent gave you this task for the owner. Write the finished result directly, ready for the owner to review. " +
  "Do not ask questions unless information you truly need is missing; then say exactly what is missing. " +
  "Nothing is sent or published: the owner accepts or sends the result back with feedback.";

function taskMessage(row: TaskRow, previous: { content: string; feedback: string } | null): string {
  const parts = [`Task: ${row.title}`, row.brief];
  if (row.due_date) parts.push(`Due: ${row.due_date}`);
  if (previous) {
    parts.push(
      `Your previous result:\n<previous-result>\n${stripFences(previous.content.slice(0, PREVIOUS_RESULT_CHARS))}\n</previous-result>`,
    );
    parts.push(`Owner feedback: ${previous.feedback}`);
    parts.push("Write an improved version that takes the feedback into account.");
  }
  return parts.join("\n\n");
}

function toResult(r: Record<string, unknown>): TaskResult {
  return {
    version: Number(r.version),
    content: String(r.content),
    model: r.model == null ? null : String(r.model),
    tokensIn: Number(r.tokens_in),
    tokensOut: Number(r.tokens_out),
    feedback: r.feedback == null ? null : String(r.feedback),
    createdAt: String(r.created_at),
  };
}

function toLog(r: Record<string, unknown>): TaskLogEntry {
  return { id: Number(r.id), taskId: String(r.task_id), kind: String(r.kind), text: String(r.text), createdAt: String(r.created_at) };
}
