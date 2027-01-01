import { contentWriter } from "./content-writer/manifest";
import { outreach } from "./outreach/manifest";
import type { PluginManifest } from "./types";
import { videoScript } from "./video-script/manifest";
import { whatsapp } from "./whatsapp/manifest";

/**
 * The data half of the plugin registry: every manifest, in the order the screens show them. It holds no engine code,
 * so the base (templates, plugin service) can use it without import cycles. The code half is index.ts.
 */
export type { PluginManifest };

export const PLUGINS: PluginManifest[] = [contentWriter, videoScript, outreach, whatsapp];

export function getPlugin(id: string): PluginManifest | undefined {
  return PLUGINS.find((p) => p.id === id);
}
