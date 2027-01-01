import { randomUUID } from "node:crypto";
import { constants, existsSync, mkdirSync, rmSync } from "node:fs";
import { copyFile, lstat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { KbFileRead, KbProposal } from "@growmos/shared";
import { KNOWLEDGE_FOLDER, UserError, type KnowledgeStore } from "../knowledge";
import { PROBLEMS, Unreadable } from "./parse";
import type { ParseRunner } from "./run";

/** The owner's uploaded documents: reading them into proposals, keeping them, opening them. */

const MAX_FILES = 10;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_PARTS = 300;
const NAME_CHARS = 80;
const HEADING_CHARS = 100;
const OPENABLE = /\.(pdf|docx|doc|md|markdown|txt)$/i;

type Upload = { name: string; waiting: string; kept: string };

/** A file name Windows accepts, without its ending. */
export function safeStem(name: string): string {
  const stem = name
    .replace(/^.*[\\/]/, "")
    .replace(/\.[a-z0-9]{1,8}$/i, "")
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .slice(0, NAME_CHARS);
  let end = stem.length;
  while (end > 0 && (stem[end - 1] === "." || stem[end - 1] === " ")) end--;
  const clean = stem.slice(0, end).trim() || "Document";
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean) ? `_${clean}` : clean;
}

export class Documents {
  private uploads = new Map<string, Upload>();

  constructor(
    private store: KnowledgeStore,
    /** Where files wait until they are added; emptied at start. */
    private waitingFolder: string,
    private filesFolder: string,
    private parse: ParseRunner,
    private openPath: (path: string) => Promise<string>,
  ) {
    rmSync(waitingFolder, { recursive: true, force: true });
    mkdirSync(waitingFolder, { recursive: true });
    store.filesFolder = filesFolder;
  }

  async read(files: { name: string; data: ArrayBuffer }[], tableId?: string): Promise<KbFileRead[]> {
    const saved = new Map(tableId ? this.store.listEntries(tableId).map((e) => [e.title, e]) : []);
    const titles = new Set<string>();
    const results: KbFileRead[] = [];
    let room = MAX_PARTS;
    for (const [i, file] of (Array.isArray(files) ? files : []).entries()) {
      const id = randomUUID();
      const name = String(file?.name ?? "").replace(/^.*[\\/]/, "").slice(0, 200) || "Document";
      const result: KbFileRead = { id, name, proposals: [], problem: null };
      results.push(result);
      try {
        if (i >= MAX_FILES) throw new Unreadable(`Upload at most ${MAX_FILES} files at a time.`);
        if (!(file?.data instanceof ArrayBuffer)) throw new Unreadable(PROBLEMS.broken);
        if (file.data.byteLength > MAX_FILE_BYTES) throw new Unreadable(PROBLEMS.big);
        if (!room) throw new Unreadable(`Only ${MAX_PARTS} parts can be added at a time. Upload this file on its own.`);
        const bytes = new Uint8Array(file.data);
        const parsed = await this.parse(name, bytes);
        const parts = parsed.parts.slice(0, room);
        room -= parts.length;
        const stem = safeStem(name);
        const waiting = join(this.waitingFolder, id);
        await writeFile(waiting, bytes);
        this.uploads.set(id, { name: `${stem}.${parsed.kind}`, waiting, kept: "" });

        const used = new Set<string>();
        result.proposals = parts.map((part): KbProposal => {
          const heading = part.heading.slice(0, HEADING_CHARS).trim();
          const plain = heading ? `${stem}: ${heading}` : stem;
          let title = plain;
          for (let n = 2; titles.has(title); n++) title = `${plain} (${n})`;
          titles.add(title);
          const entry = saved.get(title);
          const replaces = entry && !used.has(entry.id) ? { entryId: entry.id, title: entry.title, version: entry.version } : null;
          if (replaces) used.add(replaces.entryId);
          return { key: randomUUID(), title, content: part.content, sourceUrl: null, unproven: [], replaces, file: { id, name } };
        });
        const notes: string[] = [];
        if (parsed.parts.length > parts.length || parsed.cut) {
          notes.push(`This document is very long: only its first ${parts.length} parts were taken. Split it to add the rest.`);
        }
        if (parsed.unclear) notes.push("Some characters couldn't be read. Check the text, or upload the Word file instead.");
        result.problem = notes.join(" ") || null;
      } catch (err) {
        if (!(err instanceof Unreadable)) console.error("[documents] couldn't take a file", err instanceof Error ? err.name : "");
        result.problem = err instanceof Unreadable ? err.message : PROBLEMS.broken;
      }
    }
    return results;
  }

  /**
   * Copies the uploads into the owner's files folder, each one once and never over another file.
   * `undo` takes back the copies made now, for when adding fails.
   */
  async keep(ids: string[]): Promise<{ files: Map<string, { path: string; name: string }>; undo: () => void }> {
    const files = new Map<string, { path: string; name: string }>();
    const made: Upload[] = [];
    const undo = () => {
      for (const u of made) {
        rmSync(join(this.filesFolder, u.kept), { force: true });
        u.kept = "";
      }
    };
    try {
      for (const id of new Set(ids)) {
        const upload = this.uploads.get(id);
        if (!upload) throw new UserError("Upload the document again: GrowMos no longer has it. Nothing was added.");
        if (!upload.kept || !existsSync(join(this.filesFolder, upload.kept))) {
          upload.kept = await this.copy(upload);
          made.push(upload);
        }
        files.set(id, { path: upload.kept, name: basename(upload.kept) });
      }
    } catch (err) {
      undo();
      if (err instanceof UserError) throw err;
      console.error("[documents] couldn't keep a file", (err as NodeJS.ErrnoException).code ?? "");
      throw new UserError("The document couldn't be saved in your GrowMos files folder. Nothing was added.");
    }
    return { files, undo };
  }

  async open(entryId: string): Promise<void> {
    const path = this.store.filePath(entryId);
    const gone = new UserError("The document is no longer in your GrowMos files folder.");
    if (!path || !OPENABLE.test(path)) throw gone;
    const full = join(this.filesFolder, KNOWLEDGE_FOLDER, basename(path));
    // Only a real file: a link put there could lead anywhere.
    if (!(await lstat(full).catch(() => null))?.isFile()) throw gone;
    if (await this.openPath(full)) throw new UserError("Windows couldn't open this document.");
  }

  private async copy(upload: Upload): Promise<string> {
    const folder = join(this.filesFolder, KNOWLEDGE_FOLDER);
    mkdirSync(folder, { recursive: true });
    const dot = upload.name.lastIndexOf(".");
    const [stem, ext] = [upload.name.slice(0, dot), upload.name.slice(dot)];
    for (let n = 1; ; n++) {
      const name = n === 1 ? upload.name : `${stem} (${n})${ext}`;
      try {
        await copyFile(upload.waiting, join(folder, name), constants.COPYFILE_EXCL);
        return `${KNOWLEDGE_FOLDER}/${name}`;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST" || n >= 1_000) throw err;
      }
    }
  }
}
