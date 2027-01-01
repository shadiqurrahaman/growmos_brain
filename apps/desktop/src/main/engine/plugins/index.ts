import { contentWriter } from "./content-writer/manifest";
import { outreachPlugin } from "./outreach/module";
import type { PluginModule } from "./types";
import { videoScript } from "./video-script/manifest";
import { whatsapp } from "./whatsapp/manifest";

/** The code half of the plugin registry. Only the start of the app uses it. */
export const PLUGIN_MODULES: PluginModule[] = [
  { manifest: contentWriter },
  { manifest: videoScript },
  outreachPlugin,
  { manifest: whatsapp },
];
