/**
 * Types shared by the GrowMos engine (Electron main process) and the screens (renderer).
 * The renderer never touches the database: it calls the engine through `window.growmos`,
 * whose shape is `GrowmosApi` below.
 */

export type KbTableKind = "shared" | "agent";

export type KbTable = {
  id: string;
  name: string;
  kind: KbTableKind;
  description: string;
  entryCount: number;
  createdAt: string;
  updatedAt: string;
};

export type KbEntry = {
  id: string;
  tableId: string;
  title: string;
  content: string;
  version: number;
  updatedAt: string;
  updatedBy: string;
};

export type KbEntryVersion = {
  version: number;
  title: string;
  content: string;
  changedBy: string;
  reason: string | null;
  createdAt: string;
};

export type SearchHit = {
  entryId: string;
  tableId: string;
  tableName: string;
  title: string;
  snippet: string;
  score: number;
  /** "meaning" = found by embedding similarity, "words" = found by keyword match, "both" = both. */
  matchedBy: "meaning" | "words" | "both";
};

export type EmbeddingStatus = {
  state: "idle" | "downloading" | "loading" | "ready" | "error";
  /** 0–100 while downloading the model the first time. */
  progress: number;
  message: string;
  /** Entries still waiting for an embedding. */
  pending: number;
};

export type UpdateStatus = {
  state: "idle" | "checking" | "downloading" | "ready" | "error";
  /** 0-100 while an update downloads. */
  progress: number;
  /** The new version once it is ready (or downloading). */
  version: string | null;
};

export type AppInfo = {
  version: string;
  dataFolder: string;
  filesFolder: string;
};


// ── Agents ────────────────────────────────────────────────────────────────

/** What an agent is: its job, limits and the knowledge it may read. One role card per agent version. */
export type RoleCard = {
  /** What the agent does, in the owner's words. */
  job: string;
  /** Things the agent must never do. */
  never: string[];
  /** Tools the agent may use. Stored but not used yet. */
  tools: string[];
  /** When the agent works on its own, as free text. Stored but not used yet. */
  schedule: string;
  /** Names of the knowledge tables this agent may read (always includes its own table). */
  knowledgeTables: string[];
  /** Model id that overrides the default model, or null to use the default. */
  model: string | null;
  /** The detailed instructions the agent follows. */
  instructions: string;
};

export type AgentStatus = "active" | "archived";

export type Agent = {
  id: string;
  name: string;
  /** Also the name of the agent's own knowledge table. */
  slug: string;
  /** Template id it was created from, if any. */
  template: string | null;
  status: AgentStatus;
  version: number;
  card: RoleCard;
  /** The chat that opens with the agent. */
  defaultChatId: string;
  createdAt: string;
  updatedAt: string;
};

export type AgentVersion = {
  version: number;
  name: string;
  card: RoleCard;
  /** "you", "feedback" (an approved suggestion) or "rollback". */
  changedBy: string;
  reason: string | null;
  createdAt: string;
};

export type AgentTemplate = {
  id: string;
  name: string;
  /** One short line for the template tile. */
  summary: string;
  /** Starting role card (knowledgeTables is filled in when the agent is created). */
  card: RoleCard;
};

/** An agent drafted by the AI from the owner's description. Not saved until the owner confirms. */
export type AgentDraft = {
  name: string;
  card: RoleCard;
};

export type ChatSource = {
  entryId: string;
  tableName: string;
  title: string;
};

export type MessageStatus = "streaming" | "ok" | "error" | "stopped";

export type Chat = {
  id: string;
  agentId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
};

export type ChatMessage = {
  id: string;
  chatId: string;
  role: "user" | "assistant";
  content: string;
  /** The model that wrote it (assistant messages). */
  model: string | null;
  tokensIn: number;
  tokensOut: number;
  /** Knowledge entries the answer was grounded in. */
  sources: ChatSource[];
  status: MessageStatus;
  /** A plain sentence when status is "error". */
  error: string | null;
  createdAt: string;
};

/** Live updates while an agent answers. Match them to the screen by chatId + messageId. */
export type ChatEvent =
  | { type: "delta"; chatId: string; messageId: string; text: string }
  /** Finished, including when the owner stopped it (message.status is "stopped"). */
  | { type: "done"; chatId: string; messageId: string; message: ChatMessage }
  | { type: "error"; chatId: string; messageId: string; error: string; message: ChatMessage };

export type SendResult = {
  userMessage: ChatMessage;
  /** The (still empty) assistant message the deltas will fill. */
  assistantMessage: ChatMessage;
};

export type SuggestionStatus = "pending" | "approved" | "rejected";

/** A change to an agent's instructions proposed after the owner gave feedback. */
export type Suggestion = {
  id: string;
  agentId: string;
  messageId: string;
  feedback: string;
  /** One line: why the AI proposes this change. */
  reason: string;
  /** The agent version the proposal was made against. */
  baseVersion: number;
  /** The full role card as it would be after approving. */
  proposedCard: RoleCard;
  status: SuggestionStatus;
  createdAt: string;
  resolvedAt: string | null;
};

export type AiModel = {
  id: string;
  /** False when OpenRouter does not list structured output for it (drafting agents may fail). Absent = unknown. */
  supportsStructuredOutput?: boolean;
  /** When OpenRouter added it (unix seconds). Absent = unknown. */
  created?: number;
  name: string;
  contextLength: number | null;
  /** US dollars per 1 million tokens, or null when unknown. */
  promptPrice: number | null;
  completionPrice: number | null;
};

/**
 * Where AI answers come from. Model ids: OpenRouter ids are unprefixed ("openai/gpt-..."); the others carry a
 * prefix: "anthropic:", "openai:", "google:". Several providers can have a key at the same time.
 */
export type AiProvider = "anthropic" | "openai" | "google" | "openrouter";

export type AiProviderStatus = {
  id: AiProvider;
  /** "Claude", "OpenAI", "Google Gemini" or "OpenRouter". */
  name: string;
  hasKey: boolean;
  keyUnreadable: boolean;
  /** "••••" plus the last 4 characters of the saved key, or null when none. */
  keyHint: string | null;
};

/** The suggested models (best / balanced / budget) of one provider that has a working key. */
export type ProviderModelChoices = {
  provider: AiProvider;
  providerName: string;
  picks: RecommendedModel[];
};

export type AiStatus = {
  /** Every provider with its own key state. */
  providers: AiProviderStatus[];
  /** True when any AI key is saved. The keys themselves never reach the screens. */
  hasKey: boolean;
  /** True when a key file exists but can't be read on this PC (copied data folder, new Windows profile). */
  keyUnreadable?: boolean;
  /** True when running with the built-in test AI (no network, no key). */
  fake: boolean;
  /** False when this PC cannot encrypt a key; saving one would fail. */
  canStoreKey: boolean;
  /** The one global default model (any provider); agents without their own model use it. */
  defaultModel: string | null;
  /** True while the default model was picked automatically and the owner has not changed it. */
  defaultModelAuto?: boolean;
};

/** A model GrowMos suggests by rule, so the owner never has to browse the full list. */
export type RecommendedModel = {
  id: string;
  name: string;
  tag: "best" | "balanced" | "budget";
  promptPrice: number | null;
  completionPrice: number | null;
};

export type GrowmosApi = {
  app: {
    info(): Promise<AppInfo>;
    openFilesFolder(): Promise<void>;
  };
  kb: {
    listTables(): Promise<KbTable[]>;
    createTable(input: { name: string; kind: KbTableKind; description?: string }): Promise<KbTable>;
    deleteTable(id: string): Promise<void>;
    listEntries(tableId: string): Promise<KbEntry[]>;
    getEntry(id: string): Promise<KbEntry | null>;
    saveEntry(input: {
      id?: string;
      tableId: string;
      title: string;
      content: string;
      /** The version the user started editing from; a mismatch means someone else changed it. */
      baseVersion?: number;
      reason?: string;
    }): Promise<KbEntry>;
    deleteEntry(id: string): Promise<void>;
    history(entryId: string): Promise<KbEntryVersion[]>;
    restore(entryId: string, version: number): Promise<KbEntry>;
    search(query: string, limit?: number): Promise<SearchHit[]>;
  };
  embeddings: {
    status(): Promise<EmbeddingStatus>;
    onStatus(listener: (status: EmbeddingStatus) => void): () => void;
  };
  agents: {
    list(opts?: { includeArchived?: boolean }): Promise<Agent[]>;
    get(id: string): Promise<Agent | null>;
    /** Creates the agent, its own knowledge table and its first chat. */
    create(input: { name: string; template?: string; card?: Partial<RoleCard> }): Promise<Agent>;
    /** Saves a new version. A baseVersion that is no longer current is refused. */
    update(input: { id: string; baseVersion: number; name?: string; card?: Partial<RoleCard>; reason?: string }): Promise<Agent>;
    versions(id: string): Promise<AgentVersion[]>;
    /** Brings an old version back as a new version. */
    rollback(id: string, version: number): Promise<Agent>;
    setStatus(id: string, status: AgentStatus): Promise<Agent>;
    templates(): Promise<AgentTemplate[]>;
    /** Asks the AI to draft a role card from a description. Nothing is saved. */
    draftFromDescription(description: string): Promise<AgentDraft>;
  };
  chats: {
    list(agentId: string): Promise<Chat[]>;
    create(agentId: string, title?: string): Promise<Chat>;
    messages(chatId: string): Promise<ChatMessage[]>;
    /** Returns at once; the answer arrives as events. Events can race the return, so match them by messageId. */
    send(input: { chatId: string; text: string }): Promise<SendResult>;
    /** Stops the answer being written in this chat (the part written so far is kept). */
    stop(chatId: string): Promise<void>;
    onEvent(listener: (event: ChatEvent) => void): () => void;
  };
  suggestions: {
    list(opts: { agentId: string; status?: SuggestionStatus }): Promise<Suggestion[]>;
    /** Owner feedback on an assistant message becomes a pending suggestion. */
    submitFeedback(input: { messageId: string; feedback: string }): Promise<Suggestion>;
    /** Approving saves a new agent version and returns it. */
    approve(id: string): Promise<Agent>;
    reject(id: string): Promise<void>;
  };
  ai: {
    status(): Promise<AiStatus>;
    /**
     * Checks the key with the provider first and saves it only if it works; otherwise throws
     * "That key didn't work with <provider>." and nothing changes. Keys of other providers are kept.
     * Without `provider` it is guessed from the key's look (sk-ant-, sk-or-, AIza, sk-), else OpenRouter.
     */
    setKey(key: string, provider?: AiProvider): Promise<void>;
    clearKey(provider?: AiProvider): Promise<void>;
    /** Checks the saved key of that provider without writing anything (default: provider of the default model). */
    testConnection(provider?: AiProvider): Promise<{ limitRemaining: number | null }>;
    /** Sets the one global default model (any provider's id), or null to clear it. */
    setDefaultModel(modelId: string | null): Promise<void>;
    /** Optional/internal: a provider's full model list (default OpenRouter). The screens should use modelChoices. */
    listModels(opts?: { refresh?: boolean; provider?: AiProvider }): Promise<AiModel[]>;
    /** The suggested models of every provider that has a working key. Cached; `refresh` asks the providers again. */
    modelChoices(opts?: { refresh?: boolean }): Promise<ProviderModelChoices[]>;
    /** All picks of modelChoices, flattened (kept for older screens). */
    recommendedModels(opts?: { provider?: AiProvider }): Promise<RecommendedModel[]>;
  };
  updates: {
    status(): Promise<UpdateStatus>;
    onStatus(listener: (status: UpdateStatus) => void): () => void;
    /** Closes GrowMos, installs the downloaded update and reopens it. */
    restart(): Promise<void>;
  };
};

/** Table and folder names: lowercase letters, digits and underscores, like "post_generation". */
export const TABLE_NAME = /^[a-z][a-z0-9_]{1,39}$/;

export function toTableName(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/^(\d)/, "t_$1")
    .slice(0, 40);
}
