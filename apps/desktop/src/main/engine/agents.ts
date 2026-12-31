import { randomUUID } from "node:crypto";
import { TABLE_NAME, toTableName, type Agent, type AgentKind, type AgentStatus, type AgentTemplate, type AgentVersion, type RoleCard } from "@growmos/shared";
import { tx, type Db } from "./db";
import { UserError, type KnowledgeStore } from "./knowledge";
import { getTemplate, TEMPLATES } from "./templates";

const LIMITS = { name: 80, job: 2_000, instructions: 20_000, listItems: 20, item: 300, schedule: 200, model: 200, reason: 200 };
const now = () => new Date().toISOString();

function text(value: unknown, field: string, max: number, required: boolean): string {
  const t = typeof value === "string" ? value.trim() : "";
  if (required && !t) throw new UserError(`${field} can't be empty.`);
  if (t.length > max) throw new UserError(`${field} ${/s$/.test(field) ? "are" : "is"} too long (max ${max.toLocaleString()} characters).`);
  return t;
}

function list(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new UserError(`${field} must be a list.`);
  const items = value.map((v) => text(v, field, LIMITS.item, false)).filter(Boolean);
  if (items.length > LIMITS.listItems) throw new UserError(`${field} can have at most ${LIMITS.listItems} items.`);
  return Array.from(new Set(items));
}

/** Checks and tidies a role card from the screens or the AI. Throws UserError with a plain sentence. */
export function cleanRoleCard(card: Partial<RoleCard>): RoleCard {
  const model = typeof card.model === "string" ? card.model.trim() : "";
  if (model.length > LIMITS.model) throw new UserError("That model name is too long.");
  return {
    job: text(card.job, "The job", LIMITS.job, true),
    never: list(card.never, "The \"never\" list"),
    tools: list(card.tools, "The tools list"),
    schedule: text(card.schedule, "The schedule", LIMITS.schedule, false),
    knowledgeTables: list(card.knowledgeTables, "The knowledge tables"),
    model: model || null,
    instructions: text(card.instructions, "The instructions", LIMITS.instructions, false),
  };
}

type AgentRow = {
  id: string;
  name: string;
  slug: string;
  template: string | null;
  status: AgentStatus;
  kind: AgentKind;
  version: number;
  default_chat_id: string | null;
  created_at: string;
  updated_at: string;
};

/** Agents and their versioned role cards. Every change is a new version; rollback restores one as a new version. */
export class AgentStore {
  constructor(private db: Db, private store: KnowledgeStore) {}

  /** Runs inside the creating transaction for an agent made from a template (the plugin service links it). */
  onTemplateCreate: (agentId: string, templateId: string) => void = () => {};
  /** Runs when an archived agent becomes active again, before the change listeners. */
  onRestore: (agentId: string) => void = () => {};
  private archiveListeners: ((agentId: string, why: string) => void)[] = [];

  /** Calls `fn` when an agent is archived, so its work stops whichever way that happened. */
  onArchive(fn: (agentId: string, why: string) => void) {
    this.archiveListeners.push(fn);
  }

  private changeListeners: ((agentId: string) => void)[] = [];

  /** Calls `fn` after an agent is created, edited, archived or restored. */
  onChange(fn: (agentId: string) => void) {
    this.changeListeners.push(fn);
  }

  private notify(agentId: string) {
    for (const fn of this.changeListeners) {
      try {
        fn(agentId);
      } catch (err) {
        console.error("[agents] listener failed", err);
      }
    }
  }

  templates(): AgentTemplate[] {
    return TEMPLATES;
  }

  list(opts: { includeArchived?: boolean } = {}): Agent[] {
    const rows = this.db
      .prepare(`SELECT * FROM agents WHERE kind = 'agent' ${opts.includeArchived ? "" : "AND status = 'active'"} ORDER BY created_at, name`)
      .all() as AgentRow[];
    return rows.map((r) => this.toAgent(r));
  }

  get(id: string): Agent | null {
    const row = this.db.prepare("SELECT * FROM agents WHERE id = ?").get(id) as AgentRow | undefined;
    return row ? this.toAgent(row) : null;
  }

  require(id: string): Agent {
    const agent = this.get(id);
    if (!agent) throw new UserError("That agent no longer exists.");
    return agent;
  }

  /** The built-in master agent: created once, never listed, never archived. */
  ensureMaster(): Agent {
    const row = this.db.prepare("SELECT * FROM agents WHERE kind = 'master'").get() as AgentRow | undefined;
    if (row) return this.toAgent(row);
    const id = randomUUID();
    const chatId = randomUUID();
    const at = now();
    const card: RoleCard = {
      job: "Talks with the owner, turns requests into a plan of tasks for the agents, and reports on the team from recorded updates.",
      never: ["Invent progress that is not recorded", "Start work before the owner approves the plan"],
      tools: [],
      schedule: "",
      knowledgeTables: [],
      model: null,
      instructions: "",
    };
    tx(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO agents (id, name, slug, template, status, kind, version, default_chat_id, created_at, updated_at)
           VALUES (?, 'Master agent', '_master', NULL, 'active', 'master', 1, ?, ?, ?)`,
        )
        .run(id, chatId, at, at);
      this.addVersion(id, 1, "Master agent", card, "you", "Created", at);
      this.db
        .prepare("INSERT INTO chats (id, agent_id, title, created_at, updated_at) VALUES (?, ?, 'New chat', ?, ?)")
        .run(chatId, id, at, at);
    });
    return this.require(id);
  }

  /** `inTx` runs inside the creating transaction, in place of the template hook. */
  create(input: { name: string; template?: string; card?: Partial<RoleCard> }, inTx?: (agentId: string) => void): Agent {
    const name = text(input.name, "The name", LIMITS.name, true);
    let start: Partial<RoleCard> = {};
    if (input.template) {
      const template = getTemplate(input.template);
      if (!template) throw new UserError("That template doesn't exist.");
      // The template's own table list is empty: leave knowledgeTables undefined so the shared tables apply.
      start = { ...template.card, knowledgeTables: undefined };
    }
    const merged = { ...start, ...input.card };

    const id = randomUUID();
    const chatId = randomUUID();
    const at = now();
    tx(this.db, () => {
      const slug = this.freeSlug(name);
      // The agent's own knowledge table, plus the shared tables, are readable by default.
      const own = this.store.createTable({ name: slug, kind: "agent", description: `Knowledge for ${name}` });
      const shared = this.store.listTables().filter((t) => t.kind === "shared").map((t) => t.name);
      const knowledgeTables = Array.from(new Set([own.name, ...(merged.knowledgeTables !== undefined ? merged.knowledgeTables : shared)]));
      const card = this.checkTables(cleanRoleCard({ ...merged, knowledgeTables }), own.name, undefined);

      this.db
        .prepare(
          `INSERT INTO agents (id, name, slug, template, status, version, default_chat_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'active', 1, ?, ?, ?)`,
        )
        .run(id, name, slug, input.template || null, chatId, at, at);
      this.addVersion(id, 1, name, card, "you", "Created", at);
      this.db
        .prepare("INSERT INTO chats (id, agent_id, title, created_at, updated_at) VALUES (?, ?, 'New chat', ?, ?)")
        .run(chatId, id, at, at);
      if (inTx) inTx(id);
      else if (input.template) this.onTemplateCreate(id, input.template);
    });
    this.notify(id);
    return this.require(id);
  }

  /** Saves name and/or role card changes as a new version. */
  update(input: {
    id: string;
    baseVersion: number;
    name?: string;
    card?: Partial<RoleCard>;
    reason?: string;
    by?: string;
  }): Agent {
    const current = this.require(input.id);
    if (input.baseVersion !== current.version) {
      throw new UserError(
        `This agent changed while you were editing (now version ${current.version}). Close it, reopen it and try again.`,
      );
    }
    const name = input.name === undefined ? current.name : text(input.name, "The name", LIMITS.name, true);
    const reason = input.reason === undefined ? null : text(input.reason, "The reason", LIMITS.reason, false) || null;
    // The master has no knowledge table of its own (its slug is not a table name).
    const card = this.checkTables(cleanRoleCard({ ...current.card, ...input.card }), current.kind === "master" ? null : current.slug, current.card.knowledgeTables);
    return this.saveVersion(current, name, card, input.by ?? "you", reason);
  }

  versions(id: string): AgentVersion[] {
    this.require(id);
    const rows = this.db
      .prepare("SELECT * FROM agent_versions WHERE agent_id = ? ORDER BY version DESC")
      .all(id) as Record<string, unknown>[];
    return rows.map((r) => ({
      version: Number(r.version),
      name: String(r.name),
      card: JSON.parse(String(r.card)) as RoleCard,
      changedBy: String(r.changed_by),
      reason: r.reason == null ? null : String(r.reason),
      createdAt: String(r.created_at),
    }));
  }

  rollback(id: string, version: number): Agent {
    const current = this.require(id);
    const old = this.versions(id).find((v) => v.version === version);
    if (!old) throw new UserError(`Version ${version} wasn't found.`);
    return this.saveVersion(current, old.name, old.card, "rollback", `Restored version ${version}`);
  }

  /** Archiving stops the agent's tasks and answers; `why` goes into the task log. */
  setStatus(id: string, status: AgentStatus, why = "the agent was archived"): Agent {
    const before = this.require(id);
    if (before.kind === "master") throw new UserError("The master agent can't be archived.");
    if (status !== "active" && status !== "archived") throw new UserError("Choose active or archived.");
    this.db.prepare("UPDATE agents SET status = ?, updated_at = ? WHERE id = ?").run(status, now(), id);
    if (status === "archived") for (const fn of this.archiveListeners) fn(id, why);
    else if (before.status === "archived") this.onRestore(id);
    this.notify(id);
    return this.require(id);
  }

  // ── Internals ───────────────────────────────────────────────────────────

  private saveVersion(current: Agent, name: string, card: RoleCard, by: string, reason: string | null): Agent {
    const version = current.version + 1;
    const at = now();
    tx(this.db, () => {
      this.db.prepare("UPDATE agents SET name = ?, version = ?, updated_at = ? WHERE id = ?").run(name, version, at, current.id);
      this.addVersion(current.id, version, name, card, by, reason, at);
    });
    this.notify(current.id);
    return this.require(current.id);
  }

  private addVersion(agentId: string, version: number, name: string, card: RoleCard, by: string, reason: string | null, at: string) {
    this.db
      .prepare(
        "INSERT INTO agent_versions (agent_id, version, name, card, changed_by, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(agentId, version, name, JSON.stringify(card), by, reason, at);
  }

  /**
   * Tables newly added to the card must exist. Names that were already in the previous card but have since
   * disappeared are dropped quietly. The agent's own table is always included.
   */
  private checkTables(card: RoleCard, ownTable: string | null, previous: string[] | undefined): RoleCard {
    const known = new Set(this.store.listTables().map((t) => t.name));
    const kept: string[] = [];
    for (const name of card.knowledgeTables) {
      if (known.has(name)) kept.push(name);
      else if (!previous?.includes(name)) throw new UserError(`The knowledge table "${name}" doesn't exist.`);
    }
    return { ...card, knowledgeTables: Array.from(new Set([...(ownTable ? [ownTable] : []), ...kept])) };
  }

  /** A table name from the agent's name that no agent or table uses yet. */
  private freeSlug(name: string): string {
    let base = toTableName(name);
    if (!TABLE_NAME.test(base)) base = toTableName(`agent_${base}`) || "agent";
    const taken = (s: string) =>
      Boolean(this.db.prepare("SELECT 1 FROM agents WHERE slug = ?").get(s)) ||
      Boolean(this.db.prepare("SELECT 1 FROM kb_tables WHERE name = ?").get(s));
    let slug = base.slice(0, 40);
    for (let n = 2; taken(slug); n++) slug = `${base.slice(0, 40 - String(n).length - 1)}_${n}`;
    return slug;
  }

  private toAgent(r: AgentRow): Agent {
    const v = this.db
      .prepare("SELECT card FROM agent_versions WHERE agent_id = ? AND version = ?")
      .get(r.id, r.version) as { card: string };
    return {
      id: r.id,
      name: r.name,
      slug: r.slug,
      template: r.template,
      status: r.status,
      kind: r.kind ?? "agent",
      version: r.version,
      card: JSON.parse(v.card) as RoleCard,
      defaultChatId: r.default_chat_id ?? "",
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }
}
