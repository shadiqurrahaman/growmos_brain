import { contextBridge, ipcRenderer } from "electron";
import type { EmbeddingStatus, GrowmosApi, UpdateStatus } from "@growmos/shared";

/** The only door from the screens to the engine. The screens get no Node.js access. */
async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const res = (await ipcRenderer.invoke(channel, ...args)) as { ok: true; value: T } | { ok: false; error: string };
  if (!res.ok) throw new Error(res.error);
  return res.value;
}

const api: GrowmosApi = {
  app: {
    info: () => call("app:info"),
    openFilesFolder: () => call("app:openFilesFolder"),
  },
  kb: {
    listTables: () => call("kb:listTables"),
    createTable: (input) => call("kb:createTable", input),
    deleteTable: (id) => call("kb:deleteTable", id),
    listEntries: (tableId) => call("kb:listEntries", tableId),
    getEntry: (id) => call("kb:getEntry", id),
    saveEntry: (input) => call("kb:saveEntry", input),
    deleteEntry: (id) => call("kb:deleteEntry", id),
    history: (id) => call("kb:history", id),
    restore: (id, version) => call("kb:restore", id, version),
    search: (query, limit) => call("kb:search", query, limit),
  },
  embeddings: {
    status: () => call("embeddings:status"),
    onStatus: (listener) => {
      const handler = (_e: unknown, status: EmbeddingStatus) => listener(status);
      ipcRenderer.on("embeddings:status", handler);
      return () => ipcRenderer.removeListener("embeddings:status", handler);
    },
  },
  updates: {
    status: () => call("updates:status"),
    onStatus: (listener) => {
      const handler = (_e: unknown, status: UpdateStatus) => listener(status);
      ipcRenderer.on("updates:status", handler);
      return () => ipcRenderer.removeListener("updates:status", handler);
    },
    restart: () => call("updates:restart"),
  },
};

contextBridge.exposeInMainWorld("growmos", api);
