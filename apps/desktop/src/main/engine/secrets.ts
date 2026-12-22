import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UserError } from "./knowledge";

/** The part of Electron's `safeStorage` we use (Windows DPAPI: only this Windows user can decrypt). */
export type SecretCrypto = {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
};

/**
 * Keeps secrets (the AI key) encrypted in one file each inside the data folder.
 * The plain text exists only in this process's memory, and only `get` returns it:
 * nothing in the IPC layer exposes it to the screens.
 */
export class SecretStore {
  constructor(private dir: string, private crypto: SecretCrypto) {}

  private file(name: string) {
    return join(this.dir, `${name}.secret`);
  }

  canStore(): boolean {
    return this.crypto.isEncryptionAvailable();
  }

  has(name: string): boolean {
    return existsSync(this.file(name));
  }

  set(name: string, value: string) {
    if (!this.crypto.isEncryptionAvailable()) {
      throw new UserError("This PC can't store the key safely. Sign in to Windows normally and try again.");
    }
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.file(name), this.crypto.encryptString(value));
  }

  /** The plain value, or null when none is saved or it can't be decrypted (for example on another PC). */
  get(name: string): string | null {
    if (!this.has(name)) return null;
    try {
      return this.crypto.decryptString(readFileSync(this.file(name)));
    } catch {
      return null;
    }
  }

  delete(name: string) {
    rmSync(this.file(name), { force: true });
  }
}
