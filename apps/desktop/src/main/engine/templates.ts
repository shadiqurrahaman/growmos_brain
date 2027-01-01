import type { AgentTemplate } from "@growmos/shared";
import { PLUGINS } from "./plugins/catalog";

/** Starting points for new agents: the agent of every ready plugin (one copy of each role card, in its manifest). */
export const TEMPLATES: AgentTemplate[] = PLUGINS.filter((p) => p.availability === "ready").map((p) => ({
  id: p.id,
  name: p.name,
  summary: p.summary,
  card: p.agents[0]!.card,
}));

export function getTemplate(id: string): AgentTemplate | undefined {
  return TEMPLATES.find((t) => t.id === id);
}
