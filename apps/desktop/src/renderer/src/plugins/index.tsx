import { Chat24Regular, Compose24Regular, Video24Regular } from "@fluentui/react-icons";
import { outreach } from "./outreach";
import type { CardExtra, PluginScreens } from "./types";

/** The registry: the only screen file that names plugins. Adding one is a line here (and its folder, if it has screens). */
export const PLUGIN_SCREENS: Record<string, PluginScreens> = {
  "content-writer": { icon: <Compose24Regular /> },
  "video-script": { icon: <Video24Regular /> },
  outreach,
  whatsapp: { icon: <Chat24Regular /> },
};

export const pluginScreens = (id: string): PluginScreens => PLUGIN_SCREENS[id] ?? {};

export const allPluginScreens = Object.entries(PLUGIN_SCREENS);

export const cardExtra = (tool: string): CardExtra => allPluginScreens.find(([, p]) => p.cards?.[tool])?.[1].cards![tool] ?? {};
