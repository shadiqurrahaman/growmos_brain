import type { AgentStatus, PluginInfo, PluginSetupQuestion, PluginState } from "@growmos/shared";
import type { AgentStore } from "../agents";
import { cleanAnswer, saveAnswer } from "../answers";
import { tx, type Db } from "../db";
import { shareBudget } from "../interview";
import { UserError, type KnowledgeStore } from "../knowledge";
import { NO_SETUP, type PluginCatalogLine, type SetupContext } from "../prompt";
import type { TaskService } from "../tasks";
import { getTemplate } from "../templates";
import { getPlugin, PLUGINS, type PluginManifest } from "./catalog";

/** Setup block in prompts: each answer is cut to this many characters, and the whole block to the budget. */
const SETUP_LINE_CHARS = 300;
const SETUP_BUDGET = 1_200;

/** The prompt's setup lines: each answer capped, and the whole block inside the budget (short ones keep their length). */
export function setupBlock(answers: { label: string; text: string }[]): string {
  const overhead = answers.reduce((n, a) => n + a.label.length + 5, 0); // "- Label: " + newline
  const room = shareBudget(
    answers.map((a) => Math.min(a.text.length, SETUP_LINE_CHARS)),
    answers.map(() => 1),
    SETUP_BUDGET - overhead,
  );
  return answers
    .map((a, i) => `- ${a.label}: ${a.text.length > room[i] ? `${a.text.slice(0, Math.max(0, room[i] - 1)).trimEnd()}…` : a.text}`)
    .join("\n");
}

type Link = { plugin_id: string; agent_key: string; agent_id: string; status: AgentStatus; name: string };
type AnswerRow = { question_id: string; status: string; entry_id: string | null };

/**
 * Plugins: turning a ready kind of work on and off, and its setup questions. There is no stored state: it is
 * computed from the linked agents, so archiving an agent on its own page also shows the plugin as disabled.
 * Only the screens call enable / disable / answer / skip; the AI has no way to reach them.
 */
export class PluginService {
  /** Called with the new list whenever something the screens show changes; the IPC layer forwards it. */
  onChanged: (plugins: PluginInfo[]) => void = () => {};
  private busy = false;
  private last = "";

  constructor(
    private db: Db,
    private store: KnowledgeStore,
    private agents: AgentStore,
    tasks: TaskService,
  ) {
    // An agent created from a plugin's template while the plugin has none becomes the plugin's agent.
    agents.onTemplateCreate = (agentId, templateId) => this.linkCreated(agentId, templateId);
    // A restored template agent is adopted at once, so enabling can't make a second one. enable() only restores
    // agents of a plugin that already has links, so this never acts there.
    agents.onRestore = (agentId) => {
      const p = getPlugin(this.agents.require(agentId).template ?? "");
      if (p) this.adopt(p);
    };
    agents.onChange((agentId) => {
      if (this.db.prepare("SELECT 1 FROM plugin_agents WHERE agent_id = ?").get(agentId)) this.changed();
    });
    // Setup answers, and whether a plugin's knowledge has anything in it. Only real differences are pushed.
    store.onEntryChange(() => this.changed());
    tasks.onTaskChange(() => this.changed());
  }

  /** Hands the setup answers to the prompt builders and the catalog to the master. Call once at start-up. */
  wire(
    chats: { pluginSetup: (agentId: string) => SetupContext },
    tasks: { pluginSetup: (agentId: string) => SetupContext },
    master: { pluginCatalog: () => PluginCatalogLine[] },
  ) {
    chats.pluginSetup = (id) => this.setupContext(id);
    tasks.pluginSetup = (id) => this.setupContext(id);
    master.pluginCatalog = () => this.catalog();
  }

  /** A plugin's own writer gets the setup answers too. */
  wireWriter(writer: { pluginSetup: (agentId: string) => SetupContext }) {
    writer.pluginSetup = (id) => this.setupContext(id);
  }

  /** Start-up: existing agents are taken over (see adopt). Safe to run at every start. */
  start() {
    for (const p of PLUGINS) this.adopt(p);
    this.last = JSON.stringify(this.list());
  }

  list(): PluginInfo[] {
    return PLUGINS.map((p) => this.info(p));
  }

  catalog(): PluginCatalogLine[] {
    return PLUGINS.map((p) => {
      const links = this.links(p.id);
      const agentIds = links.filter((l) => l.status === "active").map((l) => l.agent_id);
      return { id: p.id, name: p.name, summary: p.summary, state: this.state(p, links), agentIds, knowledge: this.knowledge(p, links).names };
    });
  }

  enable(id: string): PluginInfo {
    const p = this.require(id);
    if (p.availability !== "ready") throw new UserError(`${p.name} isn't available yet.`);
    const links = this.links(p.id);
    if (this.state(p, links) === "enabled") return this.info(p);
    this.quietly(() =>
      tx(this.db, () => {
        for (const link of links) this.agents.setStatus(link.agent_id, "active");
        for (const a of p.agents) {
          if (links.some((l) => l.agent_key === a.key)) continue;
          this.agents.create(
            {
              name: this.freeName(a.name),
              // Plugins with several agents have no template for the extra ones.
              template: getTemplate(p.id) && a.key === p.agents[0].key ? p.id : undefined,
              // knowledgeTables undefined: the agent reads its own table and the shared ones.
              card: { ...a.card, knowledgeTables: undefined },
            },
            (agentId) => this.link(p, a.key, agentId),
          );
        }
      }),
    );
    return this.info(p);
  }

  /** Stops the plugin's work and archives its agents. Chats, knowledge, results and history are kept. */
  disable(id: string): PluginInfo {
    const p = this.require(id);
    const links = this.links(p.id);
    // Archiving stops their tasks and answers, the same way as archiving from the agent's page.
    this.quietly(() => {
      for (const link of links) this.agents.setStatus(link.agent_id, "archived", `the ${p.name} plugin was turned off`);
    });
    return this.info(p);
  }

  answer(id: string, questionId: string, text: string, baseVersion?: number): PluginInfo {
    const { p, q, agentId } = this.question(id, questionId);
    const answer = cleanAnswer(text);
    const current = this.entryOf(this.answerRows(p.id).get(q.id));
    // Nothing changed: no new version, no new embedding.
    if (current && current.content === answer) return this.info(p);
    this.quietly(() =>
      saveAnswer(this.store, {
        current,
        target: () => {
          const tableId = this.store.tableIdsByName([this.agents.require(agentId).slug])[0];
          if (!tableId) throw new UserError("This agent's knowledge table is missing.");
          return { tableId, title: q.entryTitle };
        },
        answer,
        baseVersion,
        reason: "Plugin setup",
        link: (entryId) => this.setRow(p.id, q.id, "answered", entryId),
      }),
    );
    return this.info(p);
  }

  /** Skipping an open question marks it skipped. An answered question keeps its answer. */
  skip(id: string, questionId: string): PluginInfo {
    const { p, q } = this.question(id, questionId);
    if (!this.entryOf(this.answerRows(p.id).get(q.id))) this.quietly(() => this.setRow(p.id, q.id, "skipped", null));
    return this.info(p);
  }

  /** Which knowledge bases the plugin's agent reads; its own one always stays. */
  setKnowledge(id: string, names: string[]): PluginInfo {
    const p = this.require(id);
    const agentId = this.links(p.id).find((l) => l.agent_key === p.agents[0]?.key)?.agent_id;
    if (!agentId) throw new UserError("Turn on this plugin first.");
    const agent = this.agents.require(agentId);
    const wanted = [...new Set([agent.slug, ...(Array.isArray(names) ? names.map(String) : [])])];
    const known = new Set(this.store.listTables().map((t) => t.name));
    // The own table may have been deleted by the owner.
    const unknown = wanted.find((n) => n !== agent.slug && !known.has(n));
    if (unknown !== undefined) throw new UserError(`The knowledge table "${unknown.slice(0, 60)}" doesn't exist.`);
    const now = agent.card.knowledgeTables;
    const kept = wanted.filter((n) => known.has(n));
    if (kept.length !== now.length || kept.some((n) => !now.includes(n))) {
      this.quietly(() =>
        this.agents.update({ id: agentId, baseVersion: agent.version, card: { knowledgeTables: kept }, reason: "Plugin setup" }),
      );
    }
    return this.info(p);
  }

  /** The current setup answers of the plugin this agent belongs to, for its prompts. */
  setupContext(agentId: string): SetupContext {
    const link = this.db.prepare("SELECT plugin_id FROM plugin_agents WHERE agent_id = ?").get(agentId) as { plugin_id: string } | undefined;
    const p = link ? getPlugin(link.plugin_id) : undefined;
    if (!p) return NO_SETUP;
    const rows = this.answerRows(p.id);
    const answered = p.setup.flatMap((q) => {
      const entry = this.entryOf(rows.get(q.id));
      return entry ? [{ label: q.entryTitle, text: entry.content.replace(/\s+/g, " ").trim(), id: entry.id }] : [];
    });
    if (!answered.length) return NO_SETUP;
    return { text: setupBlock(answered), entryIds: answered.map((a) => a.id) };
  }

  // ── Internals ───────────────────────────────────────────────────────────

  private require(id: string): PluginManifest {
    const p = getPlugin(id);
    if (!p) throw new UserError("That plugin doesn't exist.");
    return p;
  }

  private question(pluginId: string, questionId: string) {
    const p = this.require(pluginId);
    const q = p.setup.find((x) => x.id === questionId);
    if (!q) throw new UserError("That question doesn't exist.");
    const agentId = this.links(p.id).find((l) => l.agent_key === p.agents[0].key)?.agent_id;
    if (!agentId) throw new UserError("Turn on this plugin first.");
    return { p, q, agentId };
  }

  private links(pluginId: string): Link[] {
    return this.db
      .prepare(
        `SELECT p.plugin_id, p.agent_key, p.agent_id, a.status, a.name FROM plugin_agents p JOIN agents a ON a.id = p.agent_id
         WHERE p.plugin_id = ? ORDER BY p.created_at, p.rowid`,
      )
      .all(pluginId) as Link[];
  }

  private state(p: PluginManifest, links: Link[]): PluginState {
    if (p.availability === "coming_soon") return "coming_soon";
    if (!links.length) return "available";
    return links.some((l) => l.status === "active") ? "enabled" : "disabled";
  }

  private info(p: PluginManifest): PluginInfo {
    const links = this.links(p.id);
    const rows = this.answerRows(p.id);
    const setup: PluginSetupQuestion[] = p.setup.map((q) => {
      const row = rows.get(q.id);
      const entry = this.entryOf(row);
      return {
        id: q.id,
        text: q.text,
        hint: q.hint,
        // A deleted entry means the question is open again; skipped stays skipped.
        status: entry ? "answered" : row?.status === "skipped" ? "skipped" : "pending",
        answer: entry?.content ?? null,
        entryId: entry?.id ?? null,
        version: entry?.version ?? null,
      };
    });
    const open = this.db.prepare(
      `SELECT count(*) AS n FROM tasks WHERE status IN ('queued', 'working')
       AND agent_id IN (SELECT agent_id FROM plugin_agents WHERE plugin_id = ?)`,
    );
    const knowledge = this.knowledge(p, links);
    return {
      knowledge: knowledge.names,
      knowledgeReady: knowledge.ready,
      id: p.id,
      name: p.name,
      summary: p.summary,
      version: p.version,
      state: this.state(p, links),
      agents: links.map((l) => ({ id: l.agent_id, key: l.agent_key, name: l.name, status: l.status })),
      connections: p.connections.map((c) => ({ ...c })),
      setup,
      setupPending: setup.filter((q) => q.status === "pending").length,
      openTasks: (open.get(p.id) as { n: number }).n,
    };
  }

  /** The knowledge of the plugin's agent, and whether any of it has an entry. */
  private knowledge(p: PluginManifest, links: Link[]): { names: string[]; ready: boolean } {
    const agentId = links.find((l) => l.agent_key === p.agents[0]?.key)?.agent_id;
    const tables = new Map(this.store.listTables().map((t) => [t.name, t.entryCount]));
    const names = agentId ? this.agents.require(agentId).card.knowledgeTables.filter((n) => tables.has(n)) : [];
    return { names, ready: names.some((n) => tables.get(n)! > 0) };
  }

  private answerRows(pluginId: string): Map<string, AnswerRow> {
    const rows = this.db.prepare("SELECT question_id, status, entry_id FROM plugin_answers WHERE plugin_id = ?").all(pluginId) as AnswerRow[];
    return new Map(rows.map((r) => [r.question_id, r]));
  }

  private entryOf(row: AnswerRow | undefined) {
    return row?.entry_id ? this.store.getEntry(row.entry_id) : null;
  }

  private setRow(pluginId: string, questionId: string, status: "answered" | "skipped", entryId: string | null) {
    this.db
      .prepare(
        `INSERT INTO plugin_answers (plugin_id, question_id, status, entry_id, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(plugin_id, question_id) DO UPDATE SET status = excluded.status, entry_id = excluded.entry_id, updated_at = excluded.updated_at`,
      )
      .run(pluginId, questionId, status, entryId, new Date().toISOString());
  }

  /**
   * A ready plugin without an agent takes over the oldest active agent made from its template, so the owner's
   * existing agent IS the plugin's agent. The agent is not changed.
   */
  private adopt(p: PluginManifest) {
    if (p.availability !== "ready" || this.links(p.id).length) return;
    const found = this.db
      .prepare(
        `SELECT id FROM agents WHERE template = ? AND kind = 'agent' AND status = 'active'
           AND id NOT IN (SELECT agent_id FROM plugin_agents) ORDER BY created_at, rowid LIMIT 1`,
      )
      .get(p.id) as { id: string } | undefined;
    if (found) this.link(p, p.agents[0].key, found.id);
  }

  private linkCreated(agentId: string, templateId: string) {
    const p = getPlugin(templateId);
    if (p?.availability === "ready" && !this.links(p.id).length) this.link(p, p.agents[0].key, agentId);
  }

  /**
   * `base_version` is the agent version that holds the plugin's own card, so a later app update can tell the
   * owner's edits from the plugin's text. NULL when no version does (the owner changed the card from the start).
   */
  private link(p: PluginManifest, key: string, agentId: string) {
    const card = p.agents.find((a) => a.key === key)!.card;
    const own = (c: { job: string; never: string[]; instructions: string }) => JSON.stringify([c.job.trim(), c.never, c.instructions.trim()]);
    const base = [...this.agents.versions(agentId)].reverse().find((v) => own(v.card) === own(card))?.version ?? null;
    this.db
      .prepare("INSERT INTO plugin_agents (plugin_id, agent_key, agent_id, plugin_version, base_version, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(p.id, key, agentId, p.version, base, new Date().toISOString());
  }

  private freeName(name: string): string {
    const taken = new Set(this.agents.list().map((a) => a.name.trim().toLowerCase()));
    let free = name;
    for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${name} ${n}`;
    return free;
  }

  /** Runs several changes, then pushes one update (also when it failed half way). */
  private quietly(fn: () => void) {
    this.busy = true;
    try {
      fn();
    } finally {
      this.busy = false;
      this.changed();
    }
  }

  /** Pushes the list only when it differs from what was last pushed. */
  private changed() {
    if (this.busy) return;
    const list = this.list();
    const json = JSON.stringify(list);
    if (json === this.last) return;
    this.last = json;
    try {
      this.onChanged(list);
    } catch (err) {
      console.error("[plugins] listener failed", err);
    }
  }
}
