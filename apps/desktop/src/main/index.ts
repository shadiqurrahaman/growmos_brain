import { app, BrowserWindow, dialog, Menu, nativeImage, net, safeStorage, shell, Tray } from "electron";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ActionCards } from "./engine/actions";
import { AgentStore } from "./engine/agents";
import { AiService } from "./engine/ai";
import { workerRunner } from "./engine/documents/run";
import { Documents } from "./engine/documents/service";
import startDocumentReader from "./engine/documents/worker?nodeWorker";
import { ChatService } from "./engine/chat";
import { openDb } from "./engine/db";
import { EmbeddingService } from "./engine/embeddings";
import { registerIpc } from "./engine/ipc";
import { InterviewService } from "./engine/interview";
import { KbHelper } from "./engine/kbHelp";
import { KnowledgeStore } from "./engine/knowledge";
import { MasterService } from "./engine/master";
import { fakeWeb } from "./engine/web/fakeWeb";
import { realTransport } from "./engine/web/transport";
import { PLUGIN_MODULES } from "./engine/plugins";
import { PluginService } from "./engine/plugins/service";
import type { PluginBase, PluginRuntime } from "./engine/plugins/types";
import { SecretStore } from "./engine/secrets";
import { SuggestionService } from "./engine/suggestions";
import { TaskService } from "./engine/tasks";
import { ToolService } from "./engine/tools";
import electronUpdater from "electron-updater";
import { Updater } from "./updater";

/**
 * The GrowMos app: one window with the screens, a tray icon, and the engine
 * (database, knowledge, embeddings) running in this process.
 * Closing the window keeps GrowMos running in the tray, so agents can keep working.
 */

const ICON = join(__dirname, "../../resources/icon.png");
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let draining = false;
let chatService: ChatService | null = null;
let taskService: TaskService | null = null;
let runtimes: (PluginRuntime & { id: string })[] = [];

// Automated tests run with their own data folder, so they never touch (or lock out) the real app.
if (process.env.GROWMOS_DATA_DIR) app.setPath("userData", process.env.GROWMOS_DATA_DIR);

// One GrowMos per PC: a second launch just brings the existing window forward.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => showWindow());
  app.whenReady().then(start).catch((err) => {
    console.error("[start] failed", err instanceof Error ? err.message : err);
    dialog.showErrorBox("GrowMos couldn't start", "GrowMos couldn't start. Close it and open it again; if it keeps happening, restart your PC.");
    quitting = true;
    app.quit();
  });
}

async function start() {
  app.setAppUserModelId("com.growmos.app");

  // GROWMOS_DATA_DIR / GROWMOS_FILES_DIR / GROWMOS_MODEL_DIR let automated tests use throwaway folders.
  const dataFolder = process.env.GROWMOS_DATA_DIR || app.getPath("userData");
  const filesFolder = process.env.GROWMOS_FILES_DIR || join(app.getPath("documents"), "GrowMos");
  mkdirSync(dataFolder, { recursive: true });
  mkdirSync(filesFolder, { recursive: true });

  const db = openDb(join(dataFolder, "growmos.db"));
  const store = new KnowledgeStore(db);
  store.ensureStarterTables();

  const embeddings = new EmbeddingService(process.env.GROWMOS_MODEL_DIR || join(dataFolder, "models"), store);
  store.setEmbedder(embeddings);
  store.onEntriesChanged = () => embeddings.kick();

  // The AI key is encrypted with Windows (safeStorage) and kept in the data folder. GROWMOS_FAKE_AI=1 uses a test AI.
  const secrets = new SecretStore(join(dataFolder, "secrets"), {
    isEncryptionAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
    encryptString: (plain) => safeStorage.encryptStringAsync(plain),
    decryptString: (encrypted) => safeStorage.decryptStringAsync(encrypted),
  });
  await secrets.load();
  const ai = new AiService(db, secrets, {
    fake: process.env.GROWMOS_FAKE_AI === "1",
    // Chromium's network stack, so the Windows/company proxy settings are honoured.
    fetch: ((input, init) => net.fetch(input as string, init as RequestInit)) as typeof fetch,
  });
  void ai.ensureDefaultModel();
  const agents = new AgentStore(db, store);
  chatService = new ChatService(db, store, agents, ai);
  const chats = chatService;
  const suggestions = new SuggestionService(db, agents, chats, ai);
  taskService = new TaskService(db, agents, store, ai);
  const tasks = taskService;
  const master = new MasterService(db, agents, store, ai, tasks, chats);
  // The owner's profile summary goes into every agent's and the master's prompt.
  const interview = new InterviewService(db, store, ai);
  interview.wire(chats, tasks, master);
  // Plugins: setup answers go into their agents' prompts, the catalog into the master's.
  const plugins = new PluginService(db, store, agents, tasks);
  plugins.wire(chats, tasks, master);

  const fake = process.env.GROWMOS_FAKE_AI === "1";
  const webAccess = fake ? { web: fakeWeb(process.env.GROWMOS_FAKE_WEB_FILE), pauseMs: 0 } : { web: realTransport };
  // Set once the screens are connected.
  let pushWaiting = () => {};
  const base: PluginBase = {
    db,
    agents,
    store,
    ai,
    secrets,
    filesFolder,
    web: webAccess,
    ownerContext: () => interview.ownerContext(),
    setup: (agentId) => plugins.setupContext(agentId),
    fetch: (url, init) => net.fetch(url, init),
    openBrowser: (url) => shell.openExternal(url),
    pickFiles: async (options) => {
      const picked = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options));
      return picked.canceled ? [] : picked.filePaths;
    },
    testRun: fake,
    changed: () => pushWaiting(),
  };
  runtimes = PLUGIN_MODULES.flatMap(({ manifest, create }) => (create ? [{ id: manifest.id, ...create(base) }] : []));
  tasks.pluginWaiting = () => Object.fromEntries(runtimes.map((r) => [r.id, r.waiting?.() ?? 0]));
  master.pluginRecords = () => runtimes.map((r) => r.teamRecord?.() ?? "").filter(Boolean);
  const tools = new ToolService(db, agents, runtimes.flatMap((r) => r.tools ?? []));
  tools.wire(chats, tasks);
  const actions = new ActionCards(db, agents, tools);

  const updater = new Updater(() => (quitting = true), {
    isPackaged: app.isPackaged,
    autoUpdater: electronUpdater.autoUpdater as never,
  });

  const documents = new Documents(store, join(dataFolder, "uploads"), filesFolder, workerRunner(startDocumentReader), (path) =>
    shell.openPath(path),
  );

  ({ pushWaiting } = registerIpc({
    kbHelp: new KbHelper(store, agents, ai, webAccess, documents),
    documents,
    store,
    agents,
    chats,
    suggestions,
    master,
    tasks,
    interview,
    plugins,
    runtimes,
    actions,
    tools,
    ai,
    embeddings,
    info: { version: app.getVersion(), dataFolder, filesFolder },
    updater,
    getWindow: () => win,
  }));

  plugins.start(); // existing template agents become their plugin's agent
  tasks.start(); // agents pick up approved tasks (and unfinished ones from last time)
  for (const r of runtimes) r.start?.();
  updater.start(); // checks for updates when installed (does nothing in dev)

  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: true, args: ["--hidden"] });

  createTray();
  if (!process.argv.includes("--hidden")) showWindow();
  void embeddings.start();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: "GrowMos",
    icon: ICON,
    backgroundColor: "#faf9f8",
    // Our own dark top bar replaces the Windows title bar; the window buttons stay on the right.
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#1b1a19", symbolColor: "#ffffff", height: 48 },
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  Menu.setApplicationMenu(null);

  win.once("ready-to-show", () => win?.show());
  win.on("close", (e) => {
    if (!quitting) {
      e.preventDefault();
      win?.hide();
    }
  });
  win.on("closed", () => (win = null));

  // Links to websites open in the normal browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    // Company websites found by the lead finder can be plain http.
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (url !== win?.webContents.getURL()) e.preventDefault();
  });

  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(join(__dirname, "../renderer/index.html"));
}

function showWindow() {
  if (!win) createWindow();
  if (win?.isMinimized()) win.restore();
  win?.show();
  win?.focus();
}

function createTray() {
  const image = nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 });
  tray = new Tray(image);
  tray.setToolTip("GrowMos");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open GrowMos", click: showWindow },
      { type: "separator" },
      {
        label: "Quit GrowMos",
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
  tray.on("click", showWindow);
}

app.on("before-quit", (e) => {
  quitting = true;
  // Save the partial text of answers still being written before the app really quits.
  const busy = chatService?.hasRunning() || taskService?.hasRunning() || runtimes.some((r) => r.busy?.());
  // Stops the plugins' timers at once; what is already on its way (an email) is waited for below.
  const pluginsStopped = runtimes.map((r) => r.stop?.());
  if (!draining && busy) {
    e.preventDefault();
    draining = true;
    void Promise.allSettled([chatService?.stopAll(), taskService?.stopAll(), ...pluginsStopped]).finally(() => app.quit());
  }
});
// Keep running in the tray when the window is closed.
app.on("window-all-closed", () => {});
