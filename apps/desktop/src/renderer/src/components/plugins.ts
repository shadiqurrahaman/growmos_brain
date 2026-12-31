import type { PluginInfo } from "@growmos/shared";
import { useCallback, useEffect, useState, type MouseEvent } from "react";
import { errorText } from "./notify";
import { pingWaiting } from "./waiting";

const OPEN_SETUP = "growmos:open-plugin-setup";
const OPEN_AGENT = "growmos:open-agent";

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

/** Turns a plugin on. The first time it goes straight on to the setup questions. */
export function useEnablePlugin(notify: (message: string, intent?: "success" | "error") => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const enable = useCallback(
    async (plugin: PluginInfo, from?: HTMLElement | null) => {
      setBusy(plugin.id);
      try {
        const after = await window.growmos.plugins.enable(plugin.id);
        pingWaiting();
        notify(`${plugin.name} enabled`);
        if (plugin.state === "available" && after.setupPending > 0) openPluginSetup(plugin.id, from);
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
