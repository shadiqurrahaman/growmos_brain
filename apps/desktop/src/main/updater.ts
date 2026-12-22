import type { UpdateStatus } from "@growmos/shared";

/** The part of electron-updater's `autoUpdater` we use (injected so it can be tested without Electron). */
export type AutoUpdaterLike = {
  allowPrerelease: boolean;
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  logger: unknown;
  on(event: string, listener: (...args: any[]) => void): unknown;
  checkForUpdates(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
};
const HOUR = 60 * 60 * 1000;

/**
 * Self-updating from GitHub Releases. Only active in the installed app.
 * Checks at start and every hour, downloads quietly, installs on quit or on "Restart to update".
 * Errors (offline, no release yet) are logged only, never shown to the owner.
 */
export class Updater {
  private status: UpdateStatus = { state: "idle", progress: 0, version: null };
  private listeners = new Set<(s: UpdateStatus) => void>();
  private timer: NodeJS.Timeout | null = null;

  /** `beforeRestart` lets the app drop its "hide to tray" behaviour so quitAndInstall really quits. */
  constructor(
    private beforeRestart: () => void,
    private deps: { isPackaged: boolean; autoUpdater: AutoUpdaterLike },
  ) {}

  getStatus(): UpdateStatus {
    return this.status;
  }

  onStatus(listener: (s: UpdateStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start() {
    if (!this.deps.isPackaged) return;
    const autoUpdater = this.deps.autoUpdater;
    autoUpdater.allowPrerelease = true;
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.logger = console;

    autoUpdater.on("checking-for-update", () => this.set({ state: "checking" }));
    autoUpdater.on("update-available", (info: { version: string }) => this.set({ state: "downloading", progress: 0, version: info.version }));
    autoUpdater.on("update-not-available", () => this.set({ state: "idle", progress: 0, version: null }));
    autoUpdater.on("download-progress", (p: { percent: number }) => this.set({ state: "downloading", progress: Math.round(p.percent) }));
    autoUpdater.on("update-downloaded", (info: { version: string }) => this.set({ state: "ready", progress: 100, version: info.version }));
    autoUpdater.on("error", (err: { message?: string } | undefined) => {
      console.error("[updater]", err?.message ?? err);
      // Silent for the owner: keep a finished download, otherwise go back to idle.
      if (this.status.state !== "ready") this.set({ state: "idle", progress: 0, version: null });
    });

    this.check();
    this.timer = setInterval(() => this.check(), HOUR);
  }

  restart() {
    if (this.status.state !== "ready") return;
    this.beforeRestart();
    this.deps.autoUpdater.quitAndInstall(true, true);
  }

  private check() {
    // Don't restart a check while an update is downloaded or downloading.
    if (this.status.state === "ready" || this.status.state === "downloading") return;
    this.deps.autoUpdater.checkForUpdates().catch((err: { message?: string } | undefined) => console.error("[updater]", err?.message ?? err));
  }

  private set(patch: Partial<UpdateStatus>) {
    this.status = { ...this.status, ...patch };
    for (const l of this.listeners) l(this.status);
  }
}
