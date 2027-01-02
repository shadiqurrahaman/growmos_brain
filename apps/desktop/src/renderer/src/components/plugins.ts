import type { PluginInfo } from "@growmos/shared";
import { useCallback, useEffect, useState, type MouseEvent } from "react";
import { errorText } from "./notify";
import { pingWaiting } from "./waiting";

const OPEN_SETUP = "growmos:open-plugin-setup";
const OPEN_AGENT = "growmos:open-agent";
const OPEN_PLUGIN = "growmos:open-plugin";
const OPEN_SETTINGS = "growmos:open-settings";
const OPEN_APPROVALS = "growmos:open-approvals";

const emit = (name: string, detail: unknown) => window.dispatchEvent(new CustomEvent(name, { detail }));
function listen<T>(name: string, fn: (detail: T) => void): () => void {
  const h = (e: Event) => fn((e as CustomEvent<T>).detail);
  window.addEventListener(name, h);
  return () => window.removeEventListener(name, h);
}

/** `returnTo`: the tile or card to give focus back to (its `[data-plugin-open]` button) when the dialog closes. */
export type SetupRequest = { pluginId: string; returnTo?: HTMLElement | null };
/** Opens the setup dialog of a plugin (App hosts it). */
export const openPluginSetup = (pluginId: string, returnTo?: HTMLElement | null) => emit(OPEN_SETUP, { pluginId, returnTo });
export const onOpenPluginSetup = (fn: (request: SetupRequest) => void) => listen(OPEN_SETUP, fn);
/** Goes to an agent's page from anywhere (App listens). */
export const openAgentPage = (agentId: string) => emit(OPEN_AGENT, agentId);
export const onOpenAgentPage = (fn: (agentId: string) => void) => listen(OPEN_AGENT, fn);

export type PluginPlace = { pluginId: string; tab?: string; section?: string };
/** Goes to a plugin's page: on `tab`, else the one looked at last (App listens). */
export const openPlugin = (pluginId: string, tab?: string, section?: string) => emit(OPEN_PLUGIN, { pluginId, tab, section });
export const onOpenPlugin = (fn: (place: PluginPlace) => void) => listen(OPEN_PLUGIN, fn);
/** Goes to the general Settings (AI keys). */
export const openGeneralSettings = () => emit(OPEN_SETTINGS, null);
export const onOpenGeneralSettings = (fn: () => void) => listen<null>(OPEN_SETTINGS, fn);
/** Goes to Approvals. */
export const openApprovals = () => emit(OPEN_APPROVALS, null);
export const onOpenApprovals = (fn: () => void) => listen<null>(OPEN_APPROVALS, fn);

/**
 * For `onClickCapture` where a click replaces what is under the pointer (a button swapped in place, a dialog
 * opening, the next question): drops the second click of a double click. Keyboard clicks (detail 0) pass.
 */
export function ignoreRepeatClick(e: MouseEvent) {
  if (e.detail > 1) {
    e.preventDefault();
    e.stopPropagation();
  }
}

/** Live plugin list: null until the first read; follows `plugins:changed`. `failed` = the read did not work. */
export function usePluginList(): { plugins: PluginInfo[] | null; failed: boolean; retry: () => void } {
  const [plugins, setPlugins] = useState<PluginInfo[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    let pushed = false;
    const off = window.growmos.plugins.onChanged((l) => {
      pushed = true;
      if (live) setPlugins(l);
    });
    setFailed(false);
    window.growmos.plugins
      .list()
      // A push that arrived first is newer than this read.
      .then((l) => live && !pushed && setPlugins(l))
      .catch((err: unknown) => {
        console.error("Could not read the plugins:", err);
        if (live && !pushed) setFailed(true);
      });
    return () => {
      live = false;
      off();
    };
  }, [attempt]);
  return { plugins, failed: failed && plugins === null, retry: () => setAttempt((n) => n + 1) };
}

export const usePlugins = (): PluginInfo[] | null => usePluginList().plugins;

/** Turns a plugin on. The first time it goes straight on to its setup; `open` goes to its page as well. */
export function useEnablePlugin(notify: (message: string, intent?: "success" | "error") => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const enable = useCallback(
    async (plugin: PluginInfo, from?: HTMLElement | null, open?: boolean) => {
      setBusy(plugin.id);
      try {
        await window.growmos.plugins.enable(plugin.id);
        pingWaiting();
        notify(`${plugin.name} enabled`);
        if (open) openPlugin(plugin.id);
        if (plugin.state === "available") openPluginSetup(plugin.id, from);
      } catch (err) {
        notify(errorText(err), "error");
      } finally {
        setBusy(null);
      }
    },
    [notify],
  );
  return { enable, busy };
}
