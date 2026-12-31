import { ipcMain, shell, type BrowserWindow } from "electron";
import type { AppInfo } from "@growmos/shared";
import type { Updater } from "../updater";
import type { AgentStore } from "./agents";
import type { AiService } from "./ai";
import type { ChatService } from "./chat";
import type { EmbeddingService } from "./embeddings";
import type { InterviewService } from "./interview";
import { UserError, type KnowledgeStore } from "./knowledge";
import type { MasterService } from "./master";
import type { PluginService } from "./plugins/service";
import type { SuggestionService } from "./suggestions";
import type { TaskService } from "./tasks";

/**
 * Connects the screens to the engine. Each handler returns { ok, value } or { ok: false, error },
 * so the screens can show our plain-language messages instead of Electron's wrapped errors.
 */
export function registerIpc(opts: {
  store: KnowledgeStore;
  agents: AgentStore;
  chats: ChatService;
  suggestions: SuggestionService;
  master: MasterService;
  tasks: TaskService;
  interview: InterviewService;
  plugins: PluginService;
  ai: AiService;
  embeddings: EmbeddingService;
  info: AppInfo;
  updater: Updater;
  getWindow: () => BrowserWindow | null;
}) {
  const { store, embeddings, info, agents, chats, suggestions, ai, master, tasks, interview, plugins } = opts;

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

  handle("agents:list", (opts) => agents.list(opts));
  handle("agents:get", (id) => agents.get(id));
  handle("agents:create", (input) => agents.create(input));
  handle("agents:update", (input) => agents.update({ ...input, by: "you" }));
  handle("agents:versions", (id) => agents.versions(id));
  handle("agents:rollback", (id, version) => agents.rollback(id, version));
  handle("agents:setStatus", (id, status) => agents.setStatus(id, status));
  handle("agents:templates", () => agents.templates());
  handle("agents:draftFromDescription", (description) => suggestions.draftFromDescription(description));

  handle("chats:list", (agentId) => chats.list(agentId));
  handle("chats:create", (agentId, title) => chats.create(agentId, title));
  handle("chats:messages", (chatId) => chats.messages(chatId));
  handle("chats:send", (input) => {
    const { userMessage, assistantMessage, done } = chats.send(input);
    done.catch((err) => console.error("[chat] answer failed", err));
    return { userMessage, assistantMessage };
  });
  handle("chats:stop", (chatId) => chats.stop(chatId));
  chats.onEvent = (event) => opts.getWindow()?.webContents.send("chats:event", event);

  handle("suggestions:list", (input) => suggestions.list(input));
  handle("suggestions:submitFeedback", (input) => suggestions.submitFeedback(input));
  handle("suggestions:approve", (id) => suggestions.approve(id));
  handle("suggestions:reject", (id) => suggestions.reject(id));

  handle("master:info", () => master.info());

  handle("plans:get", (id) => tasks.getPlan(id));
  handle("plans:list", (opts) => tasks.listPlans(opts));
  handle("plans:update", (input) => tasks.updatePlan(input));
  handle("plans:approve", (id) => tasks.approvePlan(id));
  handle("plans:reject", (id) => tasks.rejectPlan(id));

  handle("tasks:list", (opts) => tasks.list(opts));
  handle("tasks:get", (id) => tasks.get(id));
  handle("tasks:accept", (id) => tasks.accept(id));
  handle("tasks:sendBack", (id, feedback) => tasks.sendBack(id, feedback));
  handle("tasks:retry", (id) => tasks.retry(id));
  handle("tasks:cancel", (id) => tasks.cancel(id));
  handle("tasks:assign", (id, agentId) => tasks.assign(id, agentId));
  handle("tasks:createSuggestedAgent", (id) => tasks.createSuggestedAgent(id));
  handle("tasks:waitingCount", () => tasks.waitingCount());
  tasks.onEvent = (event) => opts.getWindow()?.webContents.send("tasks:event", event);

  // The key only goes in (setKey); it is never returned to the screens.
  handle("ai:status", () => {
    void ai.ensureDefaultModel();
    return ai.status();
  });
  handle("ai:setKey", (key, provider) => ai.setKey(key, provider));
  handle("ai:clearKey", (provider) => ai.clearKey(provider));
  handle("ai:testConnection", (provider) => ai.testConnection(provider));
  handle("ai:setDefaultModel", (modelId) => ai.setDefaultModel(modelId));
  handle("ai:listModels", (opts) => ai.listModels(opts));
  handle("ai:recommendedModels", (opts) => ai.recommendedModels(opts));
  handle("ai:modelChoices", (opts) => ai.modelChoices(opts));

  handle("interview:status", () => interview.refreshedStatus());
  handle("interview:answer", (questionId, text, baseVersion, fromEntryId) => interview.answer(questionId, text, baseVersion, fromEntryId));
  handle("interview:skip", (questionId) => interview.skip(questionId));
  handle("interview:extract", (text) => interview.extract(text));
  handle("interview:hideReminder", () => interview.hideReminder());
  interview.onChanged = (status) => opts.getWindow()?.webContents.send("interview:changed", status);

  handle("plugins:list", () => plugins.list());
  handle("plugins:enable", (id) => plugins.enable(id));
  handle("plugins:disable", (id) => plugins.disable(id));
  handle("plugins:answer", (id, questionId, text, baseVersion) => plugins.answer(id, questionId, text, baseVersion));
  handle("plugins:skip", (id, questionId) => plugins.skip(id, questionId));
  plugins.onChanged = (list) => opts.getWindow()?.webContents.send("plugins:changed", list);

  handle("embeddings:status",() => embeddings.getStatus());
  embeddings.onStatus((status) => opts.getWindow()?.webContents.send("embeddings:status", status));

  handle("updates:status", () => opts.updater.getStatus());
  handle("updates:restart", () => opts.updater.restart());
  opts.updater.onStatus((status) => opts.getWindow()?.webContents.send("updates:status", status));
}
