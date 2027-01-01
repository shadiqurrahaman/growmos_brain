import { randomUUID } from "node:crypto";
import { streamText, type ModelMessage, type ToolSet } from "ai";
import type { Chat, ChatEvent, ChatMessage, ChatSource, MessageStatus, SendResult } from "@growmos/shared";
import type { AgentStore } from "./agents";
import { providerOf, toUserError, type AiService } from "./ai";
import type { Db } from "./db";
import { UserError, type KnowledgeStore } from "./knowledge";
import { buildSystemPrompt, NO_OWNER, NO_SETUP, type OwnerContext, type PromptKnowledge, type SetupContext } from "./prompt";
import { endOfTurn, NO_TOOLS, TOOL_LOOP, textOf, type ToolProvider, type TurnTools } from "./tools";

const MAX_MESSAGE_CHARS = 20_000;
const HISTORY_MESSAGES = 20;
/** Newest-first character budget for earlier messages (the knowledge block adds at most ~9k more). */
const HISTORY_CHARS = 24_000;
const SAVE_EVERY_MS = 1_000;
const KNOWLEDGE_HITS = 6;
const now = () => new Date().toISOString();

type MessageRow = {
  id: string;
  chat_id: string;
  role: "user" | "assistant";
  content: string;
  model: string | null;
  tokens_in: number;
  tokens_out: number;
  sources: string;
  status: MessageStatus;
  error: string | null;
  plan_id: string | null;
  plugin_offer: string | null;
  created_at: string;
};

export function toMessage(r: MessageRow): ChatMessage {
  return {
    id: r.id,
    chatId: r.chat_id,
    role: r.role,
    content: r.content,
    model: r.model,
    tokensIn: r.tokens_in,
    tokensOut: r.tokens_out,
    sources: JSON.parse(r.sources) as ChatSource[],
    status: r.status,
    error: r.error,
    planId: r.plan_id ?? null,
    pluginOffer: r.plugin_offer ?? null,
    createdAt: r.created_at,
  };
}

export type MasterToolCall = { toolName: string; input: unknown; invalid: boolean };

/** What makes the master agent's chat different: its own prompt (team record), a planning tool, and plan handling. */
export interface MasterHooks {
  prepare(a: { text: string; history: ModelMessage[] }): Promise<{ instructions: string; sources: ChatSource[]; tools: ToolSet }>;
  /** Handles the tool calls of a finished turn. May return a plan id, an offered plugin and replacement text for an empty answer. */
  finish(a: { chatId: string; messageId: string; content: string; toolCalls: MasterToolCall[] }): { planId: string | null; pluginOffer: string | null; content: string };
}

/** Chats with agents: stored messages, grounded prompts, streamed answers, stop. */
export class ChatService {
  /** Called for every live update; the IPC layer forwards it to the window. */
  onEvent: (event: ChatEvent) => void = () => {};
  private running = new Map<string, AbortController>();
  private finishing = new Map<string, Promise<void>>();
  private seq = 0;
  /** Set by the master service; used for chats of the built-in master agent. */
  master: MasterHooks | null = null;
  /** The owner's profile summary for the prompt; set by the interview service. */
  ownerContext: () => OwnerContext = () => NO_OWNER;
  /** The plugin setup answers of an agent; set by the plugin service. */
  pluginSetup: (agentId: string) => SetupContext = () => NO_SETUP;
  /** A normal agent's tools for one turn; set by the tool service. The master never gets these. */
  toolbox: ToolProvider = NO_TOOLS;

  constructor(
    private db: Db,
    private store: KnowledgeStore,
    private agents: AgentStore,
    private ai: AiService,
  ) {
    // Answers that were being written when the app closed are marked stopped.
    db.prepare("UPDATE messages SET status = 'stopped' WHERE status = 'streaming'").run();
    const row = db.prepare("SELECT max(seq) AS s FROM messages").get() as { s: number | null };
    this.seq = row.s ?? 0;
    agents.onArchive((agentId) => this.stopAgent(agentId));
  }

  list(agentId: string): Chat[] {
    this.agents.require(agentId);
    const rows = this.db.prepare("SELECT * FROM chats WHERE agent_id = ? ORDER BY updated_at DESC").all(agentId) as Record<string, unknown>[];
    return rows.map(toChat);
  }

  create(agentId: string, title?: string): Chat {
    this.agents.require(agentId);
    const id = randomUUID();
    const at = now();
    const name = (title ?? "").trim().slice(0, 80) || "New chat";
    this.db.prepare("INSERT INTO chats (id, agent_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(id, agentId, name, at, at);
    return this.chat(id);
  }

  messages(chatId: string): ChatMessage[] {
    this.chat(chatId);
    const rows = this.db.prepare("SELECT * FROM messages WHERE chat_id = ? ORDER BY seq").all(chatId) as MessageRow[];
    return rows.map(toMessage);
  }

  getMessage(id: string): ChatMessage | null {
    const row = this.db.prepare("SELECT * FROM messages WHERE id = ?").get(id) as MessageRow | undefined;
    return row ? toMessage(row) : null;
  }

  /** The agent id a chat belongs to. */
  agentIdOf(chatId: string): string {
    return this.chat(chatId).agentId;
  }

  stop(chatId: string) {
    this.running.get(chatId)?.abort();
  }

  /** Stops the answers being written in this agent's chats (the partial text is kept). */
  stopAgent(agentId: string) {
    for (const [chatId, controller] of this.running) {
      if (this.chat(chatId).agentId === agentId) controller.abort();
    }
  }

  hasRunning(): boolean {
    return this.running.size > 0;
  }

  /** Stops every answer being written and waits until the partial text is saved (used when the app quits). */
  async stopAll(): Promise<void> {
    const pending = [...this.finishing.values()];
    for (const c of this.running.values()) c.abort();
    await Promise.allSettled(pending);
  }

  /**
   * Saves the owner's message, starts the answer, and returns at once.
   * `done` resolves when the answer has finished (used by tests); screens follow the events.
   */
  send(input: { chatId: string; text: string }): SendResult & { done: Promise<void> } {
    const text = typeof input.text === "string" ? input.text.trim() : "";
    if (!text) throw new UserError("Write a message first.");
    if (text.length > MAX_MESSAGE_CHARS) throw new UserError(`That message is too long (max ${MAX_MESSAGE_CHARS.toLocaleString()} characters).`);
    const chat = this.chat(input.chatId);
    const agent = this.agents.require(chat.agentId);
    if (agent.status !== "active") throw new UserError("This agent is archived. Restore it to chat.");
    if (this.running.has(chat.id)) throw new UserError("Wait for the answer to finish, or stop it first.");
    this.ai.assertReady();
    const modelId = this.ai.resolveModelId(agent.card.model);
    const model = this.ai.getModel(modelId);

    const history = this.history(chat.id);
    const userId = this.insertMessage(chat.id, agent.id, "user", text, "ok", null);
    const assistantId = this.insertMessage(chat.id, agent.id, "assistant", "", "streaming", modelId);
    const title = chat.title === "New chat" ? text.replace(/\s+/g, " ").slice(0, 60) : chat.title;
    this.db.prepare("UPDATE chats SET title = ?, updated_at = ? WHERE id = ?").run(title, now(), chat.id);

    const controller = new AbortController();
    this.running.set(chat.id, controller);
    const done = this.answer({ chatId: chat.id, assistantId, agentId: agent.id, text, history, model, modelId, signal: controller.signal })
      .finally(() => {
        this.running.delete(chat.id);
        this.finishing.delete(chat.id);
      });
    this.finishing.set(chat.id, done);

    return { userMessage: this.getMessage(userId)!, assistantMessage: this.getMessage(assistantId)!, done };
  }

  private async answer(a: {
    chatId: string;
    assistantId: string;
    agentId: string;
    text: string;
    history: ModelMessage[];
    model: Parameters<typeof streamText>[0]["model"];
    modelId: string;
    signal: AbortSignal;
  }) {
    let content = "";
    let sources: ChatSource[] = [];
    let tokensIn = 0;
    let tokensOut = 0;
    let streamError: unknown = null;
    let planId: string | null = null;
    let pluginOffer: string | null = null;
    let lastSave = Date.now();
    try {
      const agent = this.agents.require(a.agentId);
      let instructions: string;
      let tools: ToolSet | undefined;
      let turn: TurnTools | null = null;
      if (agent.kind === "master" && this.master) {
        // The master reads every knowledge table and the team record; it can propose a plan.
        const prep = await this.master.prepare({ text: a.text, history: a.history });
        instructions = prep.instructions;
        sources = prep.sources;
        tools = prep.tools;
      } else {
        // Only the agent's allowed knowledge tables are searched.
        const tableIds = this.store.tableIdsByName(agent.card.knowledgeTables);
        // Search with the previous owner message too, so "make it shorter" still finds the right knowledge.
        const previous = [...a.history].reverse().find((m) => m.role === "user");
        const query = typeof previous?.content === "string" ? `${a.text}\n${previous.content}` : a.text;
        const setup = this.pluginSetup(agent.id);
        // Setup answers have their own block in the prompt: never twice.
        const hits = await this.store.search(query, KNOWLEDGE_HITS, tableIds, { excludeIds: setup.entryIds });
        const knowledge: PromptKnowledge[] = [];
        for (const hit of hits) {
          const entry = this.store.getEntry(hit.entryId);
          if (entry) knowledge.push({ tableName: hit.tableName, title: entry.title, content: entry.content });
        }
        sources = hits.map((h) => ({ entryId: h.entryId, tableName: h.tableName, title: h.title }));
        instructions = buildSystemPrompt(agent.name, agent.card, knowledge, this.ownerContext(), setup.text);
        turn = agent.kind === "agent" ? this.toolbox(agent.id, { chatId: a.chatId, messageId: a.assistantId }) : null;
        if (turn) {
          tools = turn.tools;
          instructions += `\n\n${turn.prompt}`;
        }
      }

      const result = streamText({
        model: a.model,
        instructions,
        ...(tools ? { tools } : {}),
        ...(turn ? TOOL_LOOP : {}),
        messages: [...a.history, { role: "user", content: a.text }],
        abortSignal: a.signal,
        maxRetries: 1,
        onError: ({ error }) => {
          streamError = error;
        },
        // AI SDK 7 calls onAbort (not onError) when the owner stops: keep whatever usage was reported.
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
      for await (const delta of textOf(result.stream)) {
        content += delta;
        if (Date.now() - lastSave >= SAVE_EVERY_MS) {
          lastSave = Date.now();
          this.db.prepare("UPDATE messages SET content = ? WHERE id = ?").run(content, a.assistantId);
        }
        this.onEvent({ type: "delta", chatId: a.chatId, messageId: a.assistantId, text: delta });
      }
      ({ content, error: streamError } = endOfTurn(turn, content, streamError, a.signal.aborted));
      if (tools && !turn && this.master && !a.signal.aborted && !streamError) {
        const calls = (await result.toolCalls).map((c) => ({
          toolName: String(c.toolName),
          input: (c as { input?: unknown }).input,
          invalid: Boolean((c as { invalid?: boolean }).invalid),
        }));
        const out = this.master.finish({ chatId: a.chatId, messageId: a.assistantId, content, toolCalls: calls });
        planId = out.planId;
        pluginOffer = out.pluginOffer;
        content = out.content;
      }
    } catch (err) {
      if (!a.signal.aborted) streamError = streamError ?? err;
    }

    let status: MessageStatus = "ok";
    let error: string | null = null;
    if (streamError) {
      status = "error";
      error = toUserError(streamError, providerOf(a.modelId)).message;
    } else if (a.signal.aborted) {
      status = "stopped";
    } else if (!content.trim()) {
      status = "error";
      error = "The AI sent back an empty answer. Try again, or choose another model.";
    }
    this.db
      .prepare("UPDATE messages SET content = ?, status = ?, error = ?, sources = ?, tokens_in = ?, tokens_out = ?, plan_id = ?, plugin_offer = ? WHERE id = ?")
      .run(content, status, error, JSON.stringify(sources), tokensIn, tokensOut, planId, pluginOffer, a.assistantId);
    this.db.prepare("UPDATE chats SET updated_at = ? WHERE id = ?").run(now(), a.chatId);

    const message = this.getMessage(a.assistantId)!;
    if (status === "error") this.onEvent({ type: "error", chatId: a.chatId, messageId: a.assistantId, error: error!, message });
    else this.onEvent({ type: "done", chatId: a.chatId, messageId: a.assistantId, message });
  }

  /** The last messages of this chat only (an agent never sees another agent's chats). */
  private history(chatId: string): ModelMessage[] {
    const rows = this.db
      .prepare(
        `SELECT role, content FROM messages WHERE chat_id = ? AND content != '' AND status IN ('ok', 'stopped')
         ORDER BY seq DESC LIMIT ?`,
      )
      .all(chatId, HISTORY_MESSAGES) as { role: "user" | "assistant"; content: string }[];
    // Keep the newest messages that fit the character budget.
    const kept: typeof rows = [];
    let total = 0;
    for (const r of rows) {
      if (kept.length && total + r.content.length > HISTORY_CHARS) break;
      kept.push({ role: r.role, content: r.content.slice(0, HISTORY_CHARS) });
      total += r.content.length;
    }
    return kept.reverse().map((r) => ({ role: r.role, content: r.content }));
  }

  private insertMessage(chatId: string, agentId: string, role: "user" | "assistant", content: string, status: MessageStatus, model: string | null) {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO messages (id, chat_id, agent_id, role, content, model, status, created_at, seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, chatId, agentId, role, content, model, status, now(), ++this.seq);
    return id;
  }

  private chat(id: string): Chat {
    const row = this.db.prepare("SELECT * FROM chats WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    if (!row) throw new UserError("That chat no longer exists.");
    return toChat(row);
  }
}

function toChat(r: Record<string, unknown>): Chat {
  return {
    id: String(r.id),
    agentId: String(r.agent_id),
    title: String(r.title),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}
