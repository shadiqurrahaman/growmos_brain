import type { OpenDialogOptions } from "electron";
import type { PluginAvailability, RoleCard } from "@growmos/shared";
import type { AgentStore } from "../agents";
import type { AiService } from "../ai";
import type { Db } from "../db";
import type { KnowledgeStore } from "../knowledge";
import type { OwnerContext, SetupContext } from "../prompt";
import type { SecretStore } from "../secrets";
import type { AgentTool } from "../tools";
import type { WebAccess } from "../web/transport";

/** What a plugin is made of. Type imports only: the manifests use this file and must stay free of engine code. */

/**
 * A plugin's data. Raise `version` when a manifest changes; an update never changes an agent the owner already has
 * (see PluginService).
 */
export type PluginManifest = {
  id: string;
  version: number;
  name: string;
  /** One short line. */
  summary: string;
  availability: PluginAvailability;
  /** The first agent's own knowledge table holds the setup answers (of plugins that ask any). */
  agents: { key: string; name: string; card: RoleCard; /** Engine tools the agent gets. */ tools?: string[] }[];
  setup: { id: string; text: string; hint: string; entryTitle: string }[];
  /** A slot for later steps: shown only, no connection logic yet. */
  connections: { id: string; name: string }[];
};

/** A role card of a plugin's agent. knowledgeTables is filled in when the agent is created. */
export const pluginCard = (card: Pick<RoleCard, "job" | "never" | "instructions">): RoleCard => ({
  ...card,
  tools: [],
  schedule: "Only when asked",
  knowledgeTables: [],
  model: null,
});

/** A ready plugin with one agent. It also is the agent template of the same id. */
export function readyPlugin(p: { id: string; name: string; summary: string; card: RoleCard; tools?: string[] }): PluginManifest {
  const { id, name, summary, card, tools = [] } = p;
  return { id, version: 1, name, summary, availability: "ready", agents: [{ key: "main", name, card, tools }], setup: [], connections: [] };
}

/** What the base hands to a plugin's code. */
export type PluginBase = {
  db: Db;
  agents: AgentStore;
  store: KnowledgeStore;
  ai: AiService;
  secrets: SecretStore;
  filesFolder: string;
  /** How web pages are read; test runs give a fake web. */
  web: WebAccess;
  /** The owner's profile summary, for prompts. */
  ownerContext: () => OwnerContext;
  /** The setup answers of an agent's plugin, for prompts. */
  setup: (agentId: string) => SetupContext;
  /** Through Chromium's network stack, so proxy settings are honoured. */
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  openBrowser: (url: string) => Promise<void>;
  /** Asks the owner for files; [] when cancelled. */
  pickFiles: (options: OpenDialogOptions) => Promise<string[]>;
  /** An automated test run: no real accounts, services or dialogs. */
  testRun: boolean;
  /** Something the base shows (what waits for the owner) may have changed. */
  changed: () => void;
};

/** The door to the screens: handlers answer like the base's own, `emit` pushes to the window. */
export type PluginIpc = {
  handle: (channel: string, fn: (...args: any[]) => unknown) => void;
  emit: (channel: string, payload?: unknown) => void;
};

/** A plugin's running code, as the base sees it. Everything is optional. */
export type PluginRuntime = {
  /** Tools its agents can be given. */
  tools?: AgentTool[];
  /** How much of it waits for the owner. */
  waiting?: () => number;
  /** A section of the main agent's team record, with its heading ("" when there is nothing). */
  teamRecord?: () => string;
  /** An AI key or model changed. */
  onAiChanged?: () => void;
  /** An action card changed. */
  onActionsChanged?: () => void;
  registerIpc?: (ipc: PluginIpc) => void;
  start?: () => void;
  /** Something must finish before the app quits. */
  busy?: () => boolean;
  /** Stops at once; resolves when what was on its way is done. */
  stop?: () => Promise<void>;
};

export type PluginModule = { manifest: PluginManifest; create?: (base: PluginBase) => PluginRuntime };
