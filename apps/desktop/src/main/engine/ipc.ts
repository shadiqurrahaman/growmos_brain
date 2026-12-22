import { ipcMain, shell, type BrowserWindow } from "electron";
import type { AppInfo } from "@growmos/shared";
import type { Updater } from "../updater";
import type { EmbeddingService } from "./embeddings";
import { UserError, type KnowledgeStore } from "./knowledge";

/**
 * Connects the screens to the engine. Each handler returns { ok, value } or { ok: false, error },
 * so the screens can show our plain-language messages instead of Electron's wrapped errors.
 */
export function registerIpc(opts: {
  store: KnowledgeStore;
  embeddings: EmbeddingService;
  info: AppInfo;
  updater: Updater;
  getWindow: () => BrowserWindow | null;
}) {
  const { store, embeddings, info } = opts;

  const handle = (channel: string, fn: (...args: any[]) => unknown) => {
    ipcMain.handle(channel, async (_event, ...args) => {
      try {
        return { ok: true, value: await fn(...args) };
      } catch (err) {
        if (err instanceof UserError) return { ok: false, error: err.message };
        console.error(`[ipc] ${channel}`, err);
        return { ok: false, error: "Something went wrong. Please try again." };
      }
    });
  };

  handle("app:info", () => info);
  handle("app:openFilesFolder", () => shell.openPath(info.filesFolder));

  handle("kb:listTables", () => store.listTables());
  handle("kb:createTable", (input) => store.createTable(input));
  handle("kb:deleteTable", (id) => store.deleteTable(id));
  handle("kb:listEntries", (tableId) => store.listEntries(tableId));
  handle("kb:getEntry", (id) => store.getEntry(id));
  handle("kb:saveEntry", (input) => store.saveEntry({ ...input, by: "you" }));
  handle("kb:deleteEntry", (id) => store.deleteEntry(id));
  handle("kb:history", (id) => store.history(id));
  handle("kb:restore", (id, version) => store.restore(id, version));
  handle("kb:search", (query, limit) => store.search(query, limit));

  handle("embeddings:status", () => embeddings.getStatus());
  embeddings.onStatus((status) => opts.getWindow()?.webContents.send("embeddings:status", status));

  handle("updates:status", () => opts.updater.getStatus());
  handle("updates:restart", () => opts.updater.restart());
  opts.updater.onStatus((status) => opts.getWindow()?.webContents.send("updates:status", status));
}
