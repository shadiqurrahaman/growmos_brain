import type { PluginAvailability, RoleCard } from "@growmos/shared";
import { getTemplate } from "../templates";

/**
 * The built-in plugins. Data only: a plugin carries no code. Raise `version` when a manifest changes; an update
 * never changes an agent the owner already has (see PluginService).
 */
export type PluginManifest = {
  id: string;
  version: number;
  name: string;
  /** One short line. */
  summary: string;
  availability: PluginAvailability;
  /** The first agent's own knowledge table holds the setup answers. */
  agents: { key: string; name: string; card: RoleCard }[];
  setup: { id: string; text: string; hint: string; entryTitle: string }[];
  /** A slot for later steps: shown only, no connection logic yet. */
  connections: { id: string; name: string }[];
};

/** A ready plugin with one agent, built from the agent template of the same id (one copy of each role card). */
function fromTemplate(id: string, setup: PluginManifest["setup"]): PluginManifest {
  const t = getTemplate(id)!;
  return { id, version: 1, name: t.name, summary: t.summary, availability: "ready", agents: [{ key: "main", name: t.name, card: t.card }], setup, connections: [] };
}

export const PLUGINS: PluginManifest[] = [
  fromTemplate("content-writer", [
    { id: "channels", text: "Where do you post?", hint: "LinkedIn, Facebook, blog", entryTitle: "Where I post" },
    { id: "topics", text: "Which topics do you want to cover?", hint: "3 to 5 topics", entryTitle: "My topics" },
  ]),
  fromTemplate("video-script", [
    { id: "platforms", text: "Where will the videos go?", hint: "YouTube, Reels, TikTok", entryTitle: "Where my videos go" },
    { id: "length", text: "How long should they be?", hint: "30 to 60 seconds", entryTitle: "Video length" },
  ]),
  fromTemplate("outreach", [
    { id: "audience", text: "Who do you want to reach?", hint: "Role, industry, country", entryTitle: "Who I want to reach" },
    { id: "goal", text: "What should they do next?", hint: "Reply, book a call", entryTitle: "What they should do next" },
    { id: "signoff", text: "How do you sign off?", hint: "Your name and title", entryTitle: "My sign-off" },
  ]),
  {
    id: "whatsapp",
    version: 1,
    name: "WhatsApp",
    summary: "Message templates and replies on WhatsApp",
    availability: "coming_soon",
    agents: [],
    setup: [],
    connections: [{ id: "whatsapp", name: "WhatsApp" }],
  },
];

export function getPlugin(id: string): PluginManifest | undefined {
  return PLUGINS.find((p) => p.id === id);
}
