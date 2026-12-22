import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { Updater, type AutoUpdaterLike } from "./updater";

function fakeUpdater() {
  const emitter = new EventEmitter();
  const au = Object.assign(emitter, {
    allowPrerelease: false,
    autoDownload: false,
    autoInstallOnAppQuit: false,
    logger: null as unknown,
    checkForUpdates: vi.fn(async () => undefined),
    quitAndInstall: vi.fn(),
  });
  return au as unknown as AutoUpdaterLike & typeof au;
}

describe("Updater.start", () => {
  it("checks for updates when the app is installed (packaged)", () => {
    const au = fakeUpdater();
    const u = new Updater(() => {}, { isPackaged: true, autoUpdater: au });
    u.start();
    expect(au.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(au.autoDownload).toBe(true);
    expect(au.autoInstallOnAppQuit).toBe(true);
  });

  it("does nothing when running unpackaged (dev)", () => {
    const au = fakeUpdater();
    new Updater(() => {}, { isPackaged: false, autoUpdater: au }).start();
    expect(au.checkForUpdates).not.toHaveBeenCalled();
  });

  it("reports progress and offers restart once downloaded", () => {
    const au = fakeUpdater();
    const before = vi.fn();
    const u = new Updater(before, { isPackaged: true, autoUpdater: au });
    u.start();
    au.emit("update-available", { version: "9.9.9" });
    au.emit("download-progress", { percent: 41.6 });
    expect(u.getStatus()).toMatchObject({ state: "downloading", progress: 42, version: "9.9.9" });
    u.restart(); // not ready yet: ignored
    expect(au.quitAndInstall).not.toHaveBeenCalled();
    au.emit("update-downloaded", { version: "9.9.9" });
    u.restart();
    expect(before).toHaveBeenCalled();
    expect(au.quitAndInstall).toHaveBeenCalledWith(true, true);
  });
});
