import type { PluginManifest } from "../types";

export const whatsapp: PluginManifest = {
  id: "whatsapp",
  version: 1,
  name: "WhatsApp",
  summary: "Message templates and replies on WhatsApp",
  availability: "coming_soon",
  agents: [],
  setup: [],
  connections: [{ id: "whatsapp", name: "WhatsApp" }],
};
