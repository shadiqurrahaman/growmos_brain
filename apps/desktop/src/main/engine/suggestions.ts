import { randomUUID } from "node:crypto";
import { generateText, Output } from "ai";
import { z } from "zod";
import type { Agent, AgentDraft, RoleCard, Suggestion, SuggestionStatus } from "@growmos/shared";
import { cleanRoleCard, type AgentStore } from "./agents";
import { providerOf, toStructuredError, type AiService } from "./ai";
import type { ChatService } from "./chat";
import type { Db } from "./db";
import { TASK_DRAFT, TASK_SUGGEST } from "./fakeModel";
import { UserError } from "./knowledge";

const now = () => new Date().toISOString();

const cut = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max).trim() : "");
const cutList = (v: unknown) => (Array.isArray(v) ? v.slice(0, 20).map((x) => cut(x, 300)).filter(Boolean) : []);

const draftSchema = z.object({
  name: z.string().describe("A short name for the agent, 1 to 4 words"),
  job: z.string().describe("What the agent does, one or two sentences"),
  never: z.array(z.string()).describe("Things the agent must never do"),
  tools: z.array(z.string()).describe("Tools it needs; an empty list if none"),
  schedule: z.string().describe("When it works on its own, in words; \"Only when asked\" if never"),
  instructions: z.string().describe("Detailed instructions the agent follows"),
});

const suggestionSchema = z.object({
  reason: z.string().describe("One short sentence: why this change fixes the feedback"),
  job: z.string(),
  never: z.array(z.string()),
  instructions: z.string(),
});

/** AI helpers that turn the owner's words into role cards: "describe the job" and feedback suggestions. */
export class SuggestionService {
  constructor(
    private db: Db,
    private agents: AgentStore,
    private chats: ChatService,
    private ai: AiService,
  ) {}

  /** Drafts a role card from a description. Nothing is saved. */
  async draftFromDescription(description: string): Promise<AgentDraft> {
    const text = typeof description === "string" ? description.trim() : "";
    if (!text) throw new UserError("Describe the job first.");
    if (text.length > 4_000) throw new UserError("That description is too long (max 4,000 characters).");
    this.ai.assertReady();
    const modelId = this.ai.resolveModelId(null);
    try {
      const { output } = await generateText({
        model: this.ai.getModel(modelId),
        instructions:
          `${TASK_DRAFT}\nYou design AI agents for a solo business owner. From the owner's description, write a role card: ` +
          "a short name, the job, what it must never do, tools, schedule and detailed instructions. " +
          "Be specific, and do not invent facts about the owner's business. The agent drafts only; the owner sends or publishes.",
        prompt: text,
        output: Output.object({ schema: draftSchema }),
        maxRetries: 1,
      });
      const o = output!;
      // AI text is trimmed to our limits instead of being rejected with owner-facing errors.
      const card = cleanRoleCard({
        job: cut(o.job, 2_000) || cut(text, 2_000),
        never: cutList(o.never),
        tools: cutList(o.tools),
        schedule: cut(o.schedule, 200),
        instructions: cut(o.instructions, 20_000),
        knowledgeTables: [],
        model: null,
      });
      return { name: cut(o.name, 80) || "New agent", card };
    } catch (err) {
      throw toStructuredError(err, providerOf(modelId));
    }
  }

  /** Owner feedback on an assistant message becomes a pending suggestion to change the agent's instructions. */
  async submitFeedback(input: { messageId: string; feedback: string }): Promise<Suggestion> {
    const feedback = typeof input.feedback === "string" ? input.feedback.trim() : "";
    if (!feedback) throw new UserError("Write your feedback first.");
    if (feedback.length > 4_000) throw new UserError("That feedback is too long (max 4,000 characters).");
    const message = this.chats.getMessage(input.messageId);
    if (!message || message.role !== "assistant") throw new UserError("Feedback can only be given on an agent's answer.");
    if (message.status === "streaming") throw new UserError("Wait for the answer to finish first.");
    if (!message.content.trim()) throw new UserError("There is no answer to give feedback on.");
    const agent = this.agents.require(this.chats.agentIdOf(message.chatId));
    this.ai.assertReady();

    const before = this.chats
      .messages(message.chatId)
      .filter((m) => m.role === "user" && m.createdAt <= message.createdAt)
      .at(-1);
    const modelId = this.ai.resolveModelId(null);
    let proposal: z.infer<typeof suggestionSchema>;
    try {
      const { output } = await generateText({
        model: this.ai.getModel(modelId),
        instructions:
          `${TASK_SUGGEST}\nYou improve an AI agent's role card. The owner gave feedback on one of its answers. ` +
          "Return the full updated job, never-list and instructions, changing only what the feedback requires, " +
          "and one short sentence saying why.\n\n" +
          `## Current role card\nJob: ${agent.card.job}\nNever:\n${agent.card.never.map((n) => `- ${n}`).join("\n")}\n` +
          `Instructions: ${agent.card.instructions}`,
        prompt:
          `Owner's request: ${before?.content ?? "(not available)"}\n\nAgent's answer: ${message.content}\n\nOwner's feedback: ${feedback}`,
        output: Output.object({ schema: suggestionSchema }),
        maxRetries: 1,
      });
      proposal = output!;
    } catch (err) {
      throw toStructuredError(err, providerOf(modelId));
    }

    const proposedCard = cleanRoleCard({
      ...agent.card,
      job: cut(proposal.job, 2_000) || agent.card.job,
      never: cutList(proposal.never),
      instructions: cut(proposal.instructions, 20_000),
    });
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO suggestions (id, agent_id, message_id, feedback, reason, base_version, proposed_card, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      )
      .run(id, agent.id, message.id, feedback, cut(proposal.reason, 200) || "Change suggested by feedback", agent.version, JSON.stringify(proposedCard), now());
    return this.get(id)!;
  }

  list(opts: { agentId: string; status?: SuggestionStatus }): Suggestion[] {
    this.agents.require(opts.agentId);
    const rows = (
      opts.status
        ? this.db.prepare("SELECT * FROM suggestions WHERE agent_id = ? AND status = ? ORDER BY created_at DESC").all(opts.agentId, opts.status)
        : this.db.prepare("SELECT * FROM suggestions WHERE agent_id = ? ORDER BY created_at DESC").all(opts.agentId)
    ) as Record<string, unknown>[];
    return rows.map(toSuggestion);
  }

  get(id: string): Suggestion | null {
    const row = this.db.prepare("SELECT * FROM suggestions WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? toSuggestion(row) : null;
  }

  /** Saves the proposal as a new agent version. Refused if the agent changed since the proposal was made. */
  approve(id: string): Agent {
    const s = this.pending(id);
    const agent = this.agents.require(s.agentId);
    if (agent.version !== s.baseVersion) {
      // The proposal is out of date: close it so it doesn't linger as pending.
      this.db.prepare("UPDATE suggestions SET status = 'rejected', resolved_at = ? WHERE id = ?").run(now(), id);
      throw new UserError("This agent changed after the suggestion was made. Send your feedback again.");
    }
    const updated = this.agents.update({
      id: agent.id,
      baseVersion: agent.version,
      card: s.proposedCard,
      reason: s.reason,
      by: "feedback",
    });
    this.db.prepare("UPDATE suggestions SET status = 'approved', resolved_at = ? WHERE id = ?").run(now(), id);
    return updated;
  }

  reject(id: string) {
    this.pending(id);
    this.db.prepare("UPDATE suggestions SET status = 'rejected', resolved_at = ? WHERE id = ?").run(now(), id);
  }

  private pending(id: string): Suggestion {
    const s = this.get(id);
    if (!s) throw new UserError("That suggestion no longer exists.");
    if (s.status !== "pending") throw new UserError("That suggestion was already handled.");
    return s;
  }
}

function toSuggestion(r: Record<string, unknown>): Suggestion {
  return {
    id: String(r.id),
    agentId: String(r.agent_id),
    messageId: String(r.message_id),
    feedback: String(r.feedback),
    reason: String(r.reason),
    baseVersion: Number(r.base_version),
    proposedCard: JSON.parse(String(r.proposed_card)) as RoleCard,
    status: r.status as SuggestionStatus,
    createdAt: String(r.created_at),
    resolvedAt: r.resolved_at == null ? null : String(r.resolved_at),
  };
}
