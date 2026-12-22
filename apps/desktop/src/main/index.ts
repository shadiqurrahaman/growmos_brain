import { app, BrowserWindow, Menu, nativeImage, shell, Tray } from "electron";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openDb } from "./engine/db";
import { EmbeddingService } from "./engine/embeddings";
import { registerIpc } from "./engine/ipc";
import { KnowledgeStore } from "./engine/knowledge";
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

// Automated tests run with their own data folder, so they never touch (or lock out) the real app.
if (process.env.GROWMOS_DATA_DIR) app.setPath("userData", process.env.GROWMOS_DATA_DIR);

// One GrowMos per PC: a second launch just brings the existing window forward.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => showWindow());
  app.whenReady().then(start);
}

function start() {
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

  const updater = new Updater(() => (quitting = true));

  registerIpc({
    store,
    embeddings,
    info: { version: app.getVersion(), dataFolder, filesFolder },
    updater,
    getWindow: () => win,
  });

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
    if (url.startsWith("https://")) void shell.openExternal(url);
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

app.on("before-quit", () => (quitting = true));
// Keep running in the tray when the window is closed.
app.on("window-all-closed", () => {});
