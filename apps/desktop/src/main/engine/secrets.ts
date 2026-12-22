import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UserError } from "./knowledge";

/**
 * The part of Electron's `safeStorage` we use, in its async form (Windows DPAPI: only this Windows user can
 * decrypt). `decryptString` returns `shouldReEncrypt` when the OS key changed and the value should be saved again.
 */
export type SecretCrypto = {
  isEncryptionAvailable(): Promise<boolean>;
  encryptString(plain: string): Promise<Buffer>;
  decryptString(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
};

/**
 * Keeps secrets (the AI keys) encrypted in one file each inside the data folder.
 * Decrypting is async, so `load()` reads every file once at start-up and keeps the plain values in memory only
 * (never on disk, never logged). After that `has`/`get`/`canStore` are synchronous and fast, which keeps status() fast.
 * Nothing in the IPC layer exposes `get` to the screens.
 *
 * Compatibility: files written by the old sync `safeStorage.encryptString` decrypt with `decryptStringAsync`
 * (Electron documents the formats as interchangeable), so existing saved keys keep working.
 */
export class SecretStore {
  private values = new Map<string, string>();
  private available = false;

  constructor(private dir: string, private crypto: SecretCrypto) {}

  private file(name: string) {
    return join(this.dir, `${name}.secret`);
  }

  /** Checks that encryption works and decrypts every saved secret into memory. Call once at start-up. */
  async load(): Promise<void> {
    this.available = await this.crypto.isEncryptionAvailable().catch(() => false);
    this.values.clear();
    if (!existsSync(this.dir)) return;
    for (const f of readdirSync(this.dir)) {
      if (!f.endsWith(".secret")) continue;
      const name = f.slice(0, -".secret".length);
      try {
        let out = await this.crypto.decryptString(readFileSync(this.file(name)));
        if (out.shouldReEncrypt) {
          // The OS key changed: decrypt again for the new value and save it in the new form.
          out = await this.crypto.decryptString(readFileSync(this.file(name)));
          writeFileSync(this.file(name), await this.crypto.encryptString(out.result));
        }
        this.values.set(name, out.result);
      } catch {
        // Can't be decrypted here (copied data folder, new Windows profile): stays "saved but unreadable".
      }
    }
  }

  canStore(): boolean {
    return this.available;
  }

  /** A secret file exists (it may still be unreadable on this PC). */
  has(name: string): boolean {
    return existsSync(this.file(name));
  }

  async set(name: string, value: string) {
    if (!this.available && !(await this.crypto.isEncryptionAvailable().catch(() => false))) {
      throw new UserError("This PC can't store the key safely. Sign in to Windows normally and try again.");
    }
    this.available = true;
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.file(name), await this.crypto.encryptString(value));
    this.values.set(name, value);
  }

  /** The plain value, or null when none is saved or it can't be decrypted on this PC. */
  get(name: string): string | null {
    return this.has(name) ? (this.values.get(name) ?? null) : null;
  }

  delete(name: string) {
    rmSync(this.file(name), { force: true });
    this.values.delete(name);
  }
}
