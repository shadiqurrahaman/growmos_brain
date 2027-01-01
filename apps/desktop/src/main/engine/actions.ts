import { randomUUID } from "node:crypto";
import type { ActionCard, ActionCardStatus, CardEdits, CardField, CardPlan } from "@growmos/shared";
import type { AgentStore } from "./agents";
import { tx, type Db } from "./db";
import { UserError } from "./knowledge";
import { LEFT_OUT, type ToolArgs, type ToolService, type TurnRef } from "./tools";

const MAX_VALUE_CHARS = 20_000;

type CardRow = {
  id: string;
  agent_id: string;
  chat_id: string | null;
  message_id: string | null;
  task_id: string | null;
  tool: string;
  plan: string;
  status: ActionCardStatus;
  result: string | null;
  created_at: string;
  updated_at: string;
};

const toCard = (r: CardRow): ActionCard => ({
  ...(JSON.parse(r.plan) as CardPlan),
  partly: (JSON.parse(r.plan) as { partly?: boolean }).partly === true,
  id: r.id,
  agentId: r.agent_id,
  chatId: r.chat_id,
  messageId: r.message_id,
  taskId: r.task_id,
  tool: r.tool,
  status: r.status,
  result: r.result,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/** The stored fields with the owner's edits. Read-only fields, unknown rows and locked cells stay as they were. */
export function applyEdits(fields: CardField[], edits: CardEdits = {}): CardField[] {
  return fields.map((field) => {
    const edit = edits?.[field.name];
    if (field.readonly || edit === undefined) return field;
    if (field.type !== "items") {
      if (typeof edit !== "string") return field;
      return { ...field, value: edit.trim().slice(0, MAX_VALUE_CHARS) };
    }
    if (!Array.isArray(edit)) return field;
    const byKey = new Map(edit.map((e) => [e.key, e]));
    return {
      ...field,
      value: field.value.map((row) => {
        const e = byKey.get(row.key);
        if (!e) return row;
        const cells = { ...row.cells };
        for (const column of field.columns) {
          const value = e.cells?.[column.key];
          if (column.editable && typeof value === "string") cells[column.key] = value.trim().slice(0, MAX_VALUE_CHARS);
        }
        return { ...row, include: Boolean(e.include), cells };
      }),
    };
  });
}

/** What the fields say, as tool arguments: rows become the ticked ones with their cells and key. */
export function argsFromFields(fields: CardField[]): ToolArgs {
  return Object.fromEntries(
    fields.map((f) => [f.name, f.type === "items" ? f.value.filter((r) => r.include).map((r) => ({ ...r.cells, key: r.key })) : f.value]),
  );
}

/** Cards a propose tool made: nothing happens until the owner approves one, and then it happens once. */
export class ActionCards {
  onChanged: () => void = () => {};

  constructor(
    private db: Db,
    private agents: AgentStore,
    private tools: ToolService,
  ) {
    tools.onPropose = (agentId, ref, name, plan) => void this.create(agentId, ref, name, plan);
    tools.onNewRun = (taskId) => this.replace(taskId);
  }

  create(agentId: string, ref: TurnRef, toolName: string, plan: CardPlan): ActionCard {
    const id = randomUUID();
    const at = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO action_cards (id, agent_id, chat_id, message_id, task_id, tool, plan, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        agentId,
        "chatId" in ref ? ref.chatId : null,
        "messageId" in ref ? ref.messageId : null,
        "taskId" in ref ? ref.taskId : null,
        toolName,
        JSON.stringify(plan),
        at,
        at,
      );
    this.onChanged();
    return this.get(id)!;
  }

  get(id: string): ActionCard | null {
    const row = this.db.prepare("SELECT * FROM action_cards WHERE id = ?").get(id) as CardRow | undefined;
    return row ? toCard(row) : null;
  }

  list(filter: { status?: ActionCardStatus; chatId?: string; messageId?: string; taskId?: string; agentId?: string } = {}): ActionCard[] {
    const columns = { status: "status", chatId: "chat_id", messageId: "message_id", taskId: "task_id", agentId: "agent_id" } as const;
    const where: string[] = [];
    const args: string[] = [];
    for (const [key, column] of Object.entries(columns)) {
      const value = filter[key as keyof typeof columns];
      if (value) (where.push(`${column} = ?`), args.push(value));
    }
    const rows = this.db
      .prepare(`SELECT * FROM action_cards ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at, rowid LIMIT 500`)
      .all(...args) as CardRow[];
    return rows.map(toCard);
  }

  /** Checks everything again with the owner's edits, then runs the action once. */
  approve(id: string, edits?: CardEdits): ActionCard {
    const card = this.requireProposed(id);
    if (this.agents.get(card.agentId)?.status !== "active") throw new UserError("This agent is turned off. Turn it on first.");
    const tool = this.tools.find(card.tool);
    if (!tool || tool.kind !== "propose") throw new UserError("This action isn't available any more.");

    const fields = applyEdits(card.fields, edits);
    const args = argsFromFields(fields);
    const fresh = tool.plan(args);
    const stored: CardPlan = {
      title: card.title,
      summary: fresh.summary,
      fields: fresh.replaceFields ? fresh.fields : fields,
      approveLabel: fresh.approveLabel,
      // Planning again only sees the rows on the card, so it can't know that some were left out.
      warnings: [...card.warnings.filter((w) => w.endsWith(LEFT_OUT)), ...fresh.warnings],
      blocked: fresh.blocked,
    };
    if (fresh.blocked) {
      this.save(id, stored);
      this.onChanged();
      throw new UserError(fresh.blocked);
    }
    try {
      // One transaction: claimed, done and recorded together, so it can't run twice or half.
      tx(this.db, () => {
        const claimed = this.db.prepare("UPDATE action_cards SET status = 'approved' WHERE id = ? AND status = 'proposed'").run(id).changes;
        if (claimed !== 1) throw new UserError("This card was already handled.");
        const done = tool.execute(args);
        if (typeof done === "string") this.finish(id, "done", done, stored);
        else this.finish(id, "done", done.result, stored, done.partly);
      });
    } catch (err) {
      // A refusal did nothing (the transaction rolled back): the card stays open, with the owner's edits, to correct.
      if (err instanceof UserError && this.get(id)?.status === "proposed") {
        this.save(id, stored);
        this.onChanged();
        throw err;
      }
      console.error(`[actions] ${card.tool}`, err);
      if (this.get(id)?.status === "proposed") this.finish(id, "failed", "Something went wrong. Please try again.", stored);
    }
    this.onChanged();
    return this.get(id)!;
  }

  reject(id: string): ActionCard {
    const card = this.requireProposed(id);
    this.finish(id, "rejected", null, card);
    this.onChanged();
    return this.get(id)!;
  }

  private save(id: string, plan: CardPlan) {
    this.db.prepare("UPDATE action_cards SET plan = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(plan), new Date().toISOString(), id);
  }

  private replace(taskId: string) {
    const n = this.db
      .prepare("UPDATE action_cards SET status = 'rejected', result = 'Replaced by a newer run', updated_at = ? WHERE task_id = ? AND status = 'proposed'")
      .run(new Date().toISOString(), taskId).changes;
    if (n) this.onChanged();
  }

  private finish(id: string, status: ActionCardStatus, result: string | null, plan: CardPlan, partly = false) {
    const { title, summary, fields, approveLabel, warnings, blocked } = plan;
    this.db
      .prepare("UPDATE action_cards SET status = ?, result = ?, plan = ?, updated_at = ? WHERE id = ?")
      .run(status, result, JSON.stringify({ title, summary, fields, approveLabel, warnings, blocked, partly }), new Date().toISOString(), id);
  }

  private requireProposed(id: string): ActionCard {
    const card = this.get(id);
    if (!card) throw new UserError("That card no longer exists.");
    if (card.status !== "proposed") throw new UserError("This card was already handled.");
    return card;
  }
}
