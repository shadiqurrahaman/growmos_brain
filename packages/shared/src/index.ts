/**
 * Types shared by the GrowMos engine (Electron main process) and the screens (renderer).
 * The renderer never touches the database: it calls the engine through `window.growmos`,
 * whose shape is `GrowmosApi` below.
 */

import type { OutreachApi } from "./plugins/outreach";

// The types of each plugin live in their own file.
export * from "./plugins/outreach";
export * from "./plugins/emailTemplates";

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
  /** Name of the document it was taken from, when a copy is kept in the files folder. Open it with `kb.openFile`. */
  file: string | null;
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

// ── Profile interview ─────────────────────────────────────────────────────

export type InterviewQuestionId =
  | "about"
  | "offer"
  | "different"
  | "customers"
  | "problems"
  | "voice"
  | "avoid"
  | "language";

export type InterviewBlockId = "business" | "customers" | "voice";

/** pending = not answered yet (also when the linked entry was deleted), skipped = the owner skipped it. */
export type InterviewQuestionStatus = "pending" | "answered" | "skipped";

export type InterviewQuestion = {
  id: InterviewQuestionId;
  block: InterviewBlockId;
  blockName: string;
  text: string;
  /** A short example or nudge. */
  hint: string;
  /** The knowledge table the answer is saved in ("profile" | "tones" | "offers") and the entry title. */
  table: string;
  title: string;
  status: InterviewQuestionStatus;
  /** The knowledge entry holding the answer (null until answered). */
  entryId: string | null;
  /** Version of that entry (null until answered). Pass it back as `baseVersion` when saving an edit. */
  version: number | null;
  /**
   * For a pending or skipped question: an older, not yet linked entry from the target table that could be its answer
   * (each old entry is suggested for at most one question). Use `answer(..., fromEntryId)` to adopt it.
   */
  suggestion: { entryId: string; title: string; text: string; version: number } | null;
  /** The CURRENT text of that entry (follows edits made in Knowledge), or null. */
  answer: string | null;
  updatedAt: string | null;
};

export type InterviewStatus = {
  /** In asking order. */
  questions: InterviewQuestion[];
  answered: number;
  skipped: number;
  /** Not answered and not skipped. */
  pending: number;
  total: number;
  /** All questions answered. The reminder shows until this is true. */
  done: boolean;
  /** ISO time until which the reminder is hidden, or null (not hidden / expired). */
  reminderHiddenUntil: string | null;
};

/** A suggested answer mapped from pasted text. Not saved. */
export type InterviewDraft = { questionId: InterviewQuestionId; text: string };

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

/** "master" is the built-in master agent (never in agents.list, not archivable). */
export type AgentKind = "agent" | "master";

export type Agent = {
  id: string;
  name: string;
  /** Also the name of the agent's own knowledge table. */
  slug: string;
  /** Template id it was created from, if any. */
  template: string | null;
  status: AgentStatus;
  /** "master" only for the built-in master agent (reached through master.info()). */
  kind: AgentKind;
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
  /** The plan the master agent proposed in this message (see plans.get), or null. */
  planId: string | null;
  /** The plugin the master agent offered in this message (see plugins.list for its live state), or null. */
  pluginOffer: string | null;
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

// ── Master agent, plans and tasks ──────────────────────────────────────────

/** The master agent and the chat the Home screen opens with it (more chats: chats.create(agent.id)). */
export type MasterInfo = {
  agent: Agent;
  chatId: string;
};

export type PlanStatus = "pending" | "approved" | "rejected";

/**
 * draft = in a plan that is not approved yet; queued = waiting for its agent; working; review = result waits
 * for the owner's Accept or send-back; done; needs_agent = approved but no agent (assign one or create the
 * suggested one); failed (error says why; retry); cancelled.
 */
export type TaskStatus = "draft" | "queued" | "working" | "review" | "done" | "needs_agent" | "failed" | "cancelled";

/** A drafted role card for an agent the master thinks is missing. One click creates it. */
export type SuggestedAgent = {
  name: string;
  job: string;
  never: string[];
  instructions: string;
};

export type Task = {
  id: string;
  planId: string;
  title: string;
  brief: string;
  agentId: string | null;
  /** The assigned agent's name, null when none. */
  agentName: string | null;
  /** Set when no existing agent fits; null once an agent is assigned. */
  suggestedAgent: SuggestedAgent | null;
  /** YYYY-MM-DD or null. */
  dueDate: string | null;
  status: TaskStatus;
  /** A plain sentence when status is "failed". */
  error: string | null;
  /** How many times a run was started. */
  attempts: number;
  /** How many results (versions) exist. */
  resultCount: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
};

export type TaskResult = {
  version: number;
  content: string;
  model: string | null;
  tokensIn: number;
  tokensOut: number;
  /** The owner's feedback that led to this version (null for the first). */
  feedback: string | null;
  createdAt: string;
};

/** One line of the update log the master agent reads ("started", "ready for review", "failed: ..."). */
export type TaskLogEntry = {
  id: number;
  taskId: string;
  kind: string;
  text: string;
  createdAt: string;
};

export type TaskDetail = Task & {
  /** Finished results, oldest first. The last one is current. */
  results: TaskResult[];
  /** The update log, oldest first. */
  events: TaskLogEntry[];
  /** The text written so far while status is "working" (refreshes with task events), else null. */
  partialContent: string | null;
  /** The owner's feedback waiting for the next run, or null. */
  pendingFeedback: string | null;
};

export type Plan = {
  id: string;
  chatId: string;
  /** The master's chat message that carries this plan (ChatMessage.planId). */
  messageId: string;
  summary: string;
  status: PlanStatus;
  tasks: Task[];
  createdAt: string;
  resolvedAt: string | null;
};

export type PlanTaskEdit = {
  id: string;
  title?: string;
  brief?: string;
  /** Assign an existing agent, or null to leave it unassigned (the suggested agent applies). */
  agentId?: string | null;
  /** YYYY-MM-DD, or null to clear. */
  dueDate?: string | null;
  /** Drops the task from the plan (a plan keeps at least one task). */
  remove?: boolean;
};

/** Pushed whenever a plan or a task changes. `waiting` is the new tasks.waitingCount().total (suggestions excluded from the push trigger). */
export type TasksEvent =
  | { type: "task"; task: Task; waiting: number }
  | { type: "plan"; plan: Plan; waiting: number };

/** What waits for the owner. */
export type WaitingCount = {
  plans: number;
  reviews: number;
  suggestions: number;
  /** Action cards waiting for approval. */
  actions: number;
  /** What each plugin has waiting for the owner, by plugin id (only plugins with something). */
  plugins: Record<string, number>;
  total: number;
};

// ── Agent tools and action cards ───────────────────────────────────────────

/** "read" tools look something up; "propose" tools only make a card the owner approves. */
export type ToolKind = "read" | "propose";

export type AgentToolInfo = { name: string; label: string; kind: ToolKind; enabled: boolean };

export type CardRow = { key: string; cells: Record<string, string>; include: boolean; ok: boolean; note: string };

export type CardField = {
  name: string;
  label: string;
  help?: string;
  readonly?: boolean;
} & (
  | { type: "text" | "textarea"; value: string }
  /** value is "YYYY-MM-DDTHH:MM" local time, or "". */
  | { type: "datetime"; value: string }
  | { type: "select"; value: string; options: { value: string; label: string }[] }
  | { type: "items"; value: CardRow[]; columns: { key: string; label: string; editable?: boolean }[] }
);

export type CardPlan = {
  title: string;
  summary: string;
  fields: CardField[];
  approveLabel: string;
  warnings: string[];
  /** A reason it can't be approved as it is, or "". */
  blocked: string;
};

export type ActionCardStatus = "proposed" | "approved" | "done" | "failed" | "rejected";

export type ActionCard = CardPlan & {
  id: string;
  agentId: string;
  chatId: string | null;
  messageId: string | null;
  taskId: string | null;
  tool: string;
  status: ActionCardStatus;
  /** What happened, once done or failed. */
  result: string | null;
  /** A `done` card that left something out (skipped, not moved, not stopped, not resumed). */
  partly: boolean;
  createdAt: string;
  updatedAt: string;
};

/** The owner's changes by field name: a text, or for rows which are ticked and their edited cells. */
export type CardEdits = Record<string, string | { key: string; include: boolean; cells?: Record<string, string> }[]>;

// ── Plugins ───────────────────────────────────────────────────────────────

export type PluginAvailability = "ready" | "coming_soon";

/**
 * Computed from the plugin's agents: none yet = available, any active = enabled, all archived = disabled
 * (also when the owner archived the agent on its own page).
 */
export type PluginState = "available" | "enabled" | "disabled" | "coming_soon";

export type PluginSetupQuestion = {
  id: string;
  text: string;
  /** A short example. */
  hint: string;
  status: InterviewQuestionStatus;
  /** The CURRENT text of the linked knowledge entry (follows edits made in Knowledge), or null. */
  answer: string | null;
  entryId: string | null;
  /** Version of that entry. Pass it back as `baseVersion` when saving an edit. */
  version: number | null;
};

export type PluginInfo = {
  /** Names of the knowledge bases its agent reads; [] before it was enabled. */
  knowledge: string[];
  /** At least one of them has an entry. */
  knowledgeReady: boolean;
  id: string;
  name: string;
  /** One short line. */
  summary: string;
  version: number;
  state: PluginState;
  /** The plugin's agents (empty until enabled), the first one holds the setup answers. */
  agents: { id: string; key: string; name: string; status: AgentStatus }[];
  /** Services it will connect to later; shown only. */
  connections: { id: string; name: string }[];
  setup: PluginSetupQuestion[];
  /** Questions neither answered nor skipped (also counted before the plugin is enabled). */
  setupPending: number;
  /** Queued and working tasks of its agents (what disabling would stop). */
  openTasks: number;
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

/** One line of a helper chat that isn't stored. */
export type ChatLine = { from: "you" | "ai"; text: string };

/** An entry the main agent proposes for a knowledge base. Nothing is saved until the owner adds it. */
export type KbProposal = {
  /** Stable within one window, so a later answer can change it. */
  key: string;
  title: string;
  content: string;
  /** The page it comes from; null = from what the owner said. */
  sourceUrl: string | null;
  /** Numbers, prices, addresses or names in it that stand neither on the page nor in the owner's words. */
  unproven: string[];
  /** An entry of this knowledge base about the same thing: adding makes a new version of it. */
  replaces: { entryId: string; title: string; version: number } | null;
  /** The uploaded document it is a part of (see `kb.readFiles`); null or missing for anything else. */
  file?: { id: string; name: string } | null;
};

/** One document the owner uploaded. Its text is split into parts an agent can read whole, in the document's own words. */
export type KbFileRead = {
  /** Keeps the document at hand until it is added or GrowMos closes. */
  id: string;
  name: string;
  /** Empty when it couldn't be read. */
  proposals: KbProposal[];
  /** Why it couldn't be read, or what was left out, in plain words. */
  problem: string | null;
};

export type KbHelpInput = {
  /** The knowledge base to add to; missing for a new one. */
  tableId?: string;
  /** The name typed so far for a new one. */
  name?: string;
  /** The last one is the owner's. Links in it are read. */
  messages: ChatLine[];
  /** What is on screen now, with the owner's edits. */
  proposals: KbProposal[];
};

export type KbHelp = {
  reply: string;
  /** A name for a new knowledge base, when the owner gave none. */
  name: string | null;
  /** The whole new list; null = nothing changed (a question or an answer). */
  proposals: KbProposal[] | null;
  /** Every link that was asked for, with the pages read, or why it couldn't be read. */
  links: { url: string; pages: number; problem: string | null }[];
};

/** The base. Each plugin adds its own part, see GrowmosApi at the end. */
export type BaseApi = {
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
    /** The main agent helps to fill a knowledge base, also from web links. Saves nothing. Takes as long as the AI does. */
    help(input: KbHelpInput): Promise<KbHelp>;
    /** Adds what the owner ticked, all or nothing; without `tableId` the knowledge base is made first. */
    addProposals(input: { tableId?: string; name?: string; proposals: KbProposal[] }): Promise<{ table: KbTable; added: number }>;
    /**
     * Reads documents (.pdf, .docx, .doc, .md, .txt) on this PC, without AI, and saves nothing. One result per file, in
     * the same order. `tableId`: the knowledge base they are for, to find entries they update.
     */
    readFiles(files: { name: string; data: ArrayBuffer }[], tableId?: string): Promise<KbFileRead[]>;
    /** Opens the kept document of an entry in its usual program. */
    openFile(entryId: string): Promise<void>;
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
    /** Archiving cancels the agent's queued and working tasks and stops its answers; restoring restarts nothing. */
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
  master: {
    /** The built-in master agent and its main chat. Chat with it through chats.* (send, stop, onEvent). */
    info(): Promise<MasterInfo>;
  };
  plans: {
    get(id: string): Promise<Plan | null>;
    /** Newest first. */
    list(opts?: { status?: PlanStatus }): Promise<Plan[]>;
    /** Edits tasks of a pending plan (title, brief, agent, due date, remove) and/or its summary. */
    update(input: { id: string; summary?: string; tasks?: PlanTaskEdit[] }): Promise<Plan>;
    /** Tasks with an agent become queued and start; the others become needs_agent. */
    approve(id: string): Promise<Plan>;
    /** Cancels the plan's tasks. */
    reject(id: string): Promise<Plan>;
  };
  tasks: {
    list(opts?: { status?: TaskStatus | TaskStatus[]; agentId?: string; planId?: string }): Promise<Task[]>;
    get(id: string): Promise<TaskDetail | null>;
    /** review -> done. */
    accept(id: string): Promise<Task>;
    /** review -> queued; the agent writes a new version taking the feedback into account. */
    sendBack(id: string, feedback: string): Promise<Task>;
    /** failed or cancelled -> queued. */
    retry(id: string): Promise<Task>;
    /** Stops a running task or drops a waiting one. */
    cancel(id: string): Promise<Task>;
    /** Gives a task without an agent an existing agent (queued if its plan is approved). */
    assign(id: string, agentId: string): Promise<Task>;
    /** Creates the agent the master suggested for this task and assigns it. */
    createSuggestedAgent(id: string): Promise<Agent>;
    /** Pending plans + tasks in review + pending suggestions. */
    waitingCount(): Promise<WaitingCount>;
    onEvent(listener: (event: TasksEvent) => void): () => void;
    /** Pushed when something of a plugin or an action card starts or stops waiting for the owner. */
    onWaiting(listener: (waiting: WaitingCount) => void): () => void;
  };
  plugins: {
    list(): Promise<PluginInfo[]>;
    /** Creates the plugin's agents the first time, turns them on again after that. Safe to call twice. */
    enable(id: string): Promise<PluginInfo>;
    /** Stops its queued and working tasks and answers, archives its agents. Chats and knowledge are kept. */
    disable(id: string): Promise<PluginInfo>;
    /**
     * Saves a setup answer as a knowledge entry of the plugin's agent (new version if already answered). Refused
     * before the plugin was enabled, for empty text, and for a stale `baseVersion`.
     */
    answer(id: string, questionId: string, text: string, baseVersion?: number): Promise<PluginInfo>;
    /** Which knowledge bases (table names) the plugin's agent reads: a new version of its role card. Its own one always stays. */
    setKnowledge(id: string, tables: string[]): Promise<PluginInfo>;
    /** Marks an open question skipped (an answered one is left as it is). */
    skip(id: string, questionId: string): Promise<PluginInfo>;
    /** Pushed with the full list when state, agent names, setup answers or open task counts change. */
    onChanged(listener: (plugins: PluginInfo[]) => void): () => void;
  };
  actions: {
    list(filter?: { status?: ActionCardStatus; chatId?: string; messageId?: string; taskId?: string; agentId?: string }): Promise<ActionCard[]>;
    get(id: string): Promise<ActionCard | null>;
    /** Checks everything again with the owner's edits, then does it once. A blocked card is refused and stays proposed. */
    approve(id: string, edits?: CardEdits): Promise<ActionCard>;
    reject(id: string): Promise<ActionCard>;
    /** Pushed when an action card is proposed, settled or planned again. */
    onChanged(listener: () => void): () => void;
  };
  agentTools: {
    /** The tools this agent gets from its plugin (empty for other agents). */
    list(agentId: string): Promise<AgentToolInfo[]>;
    set(agentId: string, name: string, enabled: boolean): Promise<AgentToolInfo[]>;
  };
  updates: {
    status(): Promise<UpdateStatus>;
    onStatus(listener: (status: UpdateStatus) => void): () => void;
    /** Closes GrowMos, installs the downloaded update and reopens it. */
    restart(): Promise<void>;
  };
  interview: {
    /** The 8 questions with their current state. Cheap: no AI. */
    status(): Promise<InterviewStatus>;
    /**
     * Saves the owner's own words (trimmed only) as a knowledge entry (new version if already answered) and
     * returns the new status. Empty text is refused. Text equal to the current answer saves nothing. A stale `baseVersion`
     * (the entry changed while the owner was editing) is refused with "This entry changed while you were editing ...".
     * With `fromEntryId` (a question's `suggestion.entryId`; pass `baseVersion` = `suggestion.version`) that existing
     * entry becomes the answer instead of a new one: linked as it is, or saved as a new version if `text` differs.
     */
    answer(questionId: InterviewQuestionId, text: string, baseVersion?: number, fromEntryId?: string): Promise<InterviewStatus>;
    /** Marks a pending question skipped (an already answered question is left as it is). Returns the new status. */
    skip(questionId: InterviewQuestionId): Promise<InterviewStatus>;
    /**
     * Needs an AI key. Maps a pasted About/LinkedIn text to draft answers for the questions it can fill.
     * NOTHING is saved: the screen lets the owner edit each draft and confirm it with `answer`.
     */
    extract(text: string): Promise<InterviewDraft[]>;
    /** Hides the reminder until the end of today (local time). Returns the new status. */
    hideReminder(): Promise<InterviewStatus>;
    /** Pushed when an answer changes, including edits/deletes of the linked entry in Knowledge. */
    onChanged(listener: (status: InterviewStatus) => void): () => void;
  };
};

/** Everything the screens can call: the base and the plugins. */
export type GrowmosApi = BaseApi & OutreachApi;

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
