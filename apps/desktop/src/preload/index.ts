import { contextBridge, ipcRenderer } from "electron";
import type { ChatEvent, EmbeddingStatus, GrowmosApi, InterviewStatus, PluginInfo, TasksEvent, UpdateStatus, WaitingCount } from "@growmos/shared";
import { call, listen } from "./call";
import { pluginApi } from "./plugins";

/** The only door from the screens to the engine. The screens get no Node.js access. */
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
    help: (input) => call("kb:help", input),
    addProposals: (input) => call("kb:addProposals", input),
    readFiles: (files, tableId) => call("kb:readFiles", files, tableId),
    openFile: (entryId) => call("kb:openFile", entryId),
  },
  agents: {
    list: (opts) => call("agents:list", opts),
    get: (id) => call("agents:get", id),
    create: (input) => call("agents:create", input),
    update: (input) => call("agents:update", input),
    versions: (id) => call("agents:versions", id),
    rollback: (id, version) => call("agents:rollback", id, version),
    setStatus: (id, status) => call("agents:setStatus", id, status),
    templates: () => call("agents:templates"),
    draftFromDescription: (description) => call("agents:draftFromDescription", description),
  },
  chats: {
    list: (agentId) => call("chats:list", agentId),
    create: (agentId, title) => call("chats:create", agentId, title),
    messages: (chatId) => call("chats:messages", chatId),
    send: (input) => call("chats:send", input),
    stop: (chatId) => call("chats:stop", chatId),
    onEvent: (listener) => {
      const handler = (_e: unknown, event: ChatEvent) => listener(event);
      ipcRenderer.on("chats:event", handler);
      return () => ipcRenderer.removeListener("chats:event", handler);
    },
  },
  suggestions: {
    list: (opts) => call("suggestions:list", opts),
    submitFeedback: (input) => call("suggestions:submitFeedback", input),
    approve: (id) => call("suggestions:approve", id),
    reject: (id) => call("suggestions:reject", id),
  },
  master: {
    info: () => call("master:info"),
  },
  plans: {
    get: (id) => call("plans:get", id),
    list: (opts) => call("plans:list", opts),
    update: (input) => call("plans:update", input),
    approve: (id) => call("plans:approve", id),
    reject: (id) => call("plans:reject", id),
  },
  tasks: {
    list: (opts) => call("tasks:list", opts),
    get: (id) => call("tasks:get", id),
    accept: (id) => call("tasks:accept", id),
    sendBack: (id, feedback) => call("tasks:sendBack", id, feedback),
    retry: (id) => call("tasks:retry", id),
    cancel: (id) => call("tasks:cancel", id),
    assign: (id, agentId) => call("tasks:assign", id, agentId),
    createSuggestedAgent: (id) => call("tasks:createSuggestedAgent", id),
    waitingCount: () => call("tasks:waitingCount"),
    onWaiting: (listener) => listen<WaitingCount>("tasks:waiting", listener),
    onEvent: (listener) => {
      const handler = (_e: unknown, event: TasksEvent) => listener(event);
      ipcRenderer.on("tasks:event", handler);
      return () => ipcRenderer.removeListener("tasks:event", handler);
    },
  },
  ai: {
    status: () => call("ai:status"),
    setKey: (key, provider) => call("ai:setKey", key, provider),
    clearKey: (provider) => call("ai:clearKey", provider),
    testConnection: (provider) => call("ai:testConnection", provider),
    setDefaultModel: (modelId) => call("ai:setDefaultModel", modelId),
    listModels: (opts) => call("ai:listModels", opts),
    recommendedModels: (opts) => call("ai:recommendedModels", opts),
    modelChoices: (opts) => call("ai:modelChoices", opts),
  },
  embeddings: {
    status: () => call("embeddings:status"),
    onStatus: (listener) => {
      const handler = (_e: unknown, status: EmbeddingStatus) => listener(status);
      ipcRenderer.on("embeddings:status", handler);
      return () => ipcRenderer.removeListener("embeddings:status", handler);
    },
  },
  interview: {
    status: () => call("interview:status"),
    answer: (questionId, text, baseVersion, fromEntryId) => call("interview:answer", questionId, text, baseVersion, fromEntryId),
    skip: (questionId) => call("interview:skip", questionId),
    extract: (text) => call("interview:extract", text),
    hideReminder: () => call("interview:hideReminder"),
    onChanged: (listener) => {
      const handler = (_e: unknown, status: InterviewStatus) => listener(status);
      ipcRenderer.on("interview:changed", handler);
      return () => ipcRenderer.removeListener("interview:changed", handler);
    },
  },
  plugins: {
    list: () => call("plugins:list"),
    enable: (id) => call("plugins:enable", id),
    disable: (id) => call("plugins:disable", id),
    answer: (id, questionId, text, baseVersion) => call("plugins:answer", id, questionId, text, baseVersion),
    skip: (id, questionId) => call("plugins:skip", id, questionId),
    setKnowledge: (id, names) => call("plugins:setKnowledge", id, names),
    onChanged: (listener) => {
      const handler = (_e: unknown, plugins: PluginInfo[]) => listener(plugins);
      ipcRenderer.on("plugins:changed", handler);
      return () => ipcRenderer.removeListener("plugins:changed", handler);
    },
  },
  ...pluginApi,
  actions: {
    list: (filter) => call("actions:list", filter),
    get: (id) => call("actions:get", id),
    approve: (id, edits) => call("actions:approve", id, edits),
    reject: (id) => call("actions:reject", id),
    onChanged: (listener) => listen("actions:changed", () => listener()),
  },
  agentTools: {
    list: (agentId) => call("agentTools:list", agentId),
    set: (agentId, name, enabled) => call("agentTools:set", agentId, name, enabled),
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
