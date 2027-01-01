import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  TABLE_NAME,
  toTableName,
  type KbEntry,
  type KbEntryVersion,
  type KbTable,
  type KbTableKind,
  type SearchHit,
} from "@growmos/shared";
import { tx, type Db } from "./db";

/** An error whose message is written for the person using the app. */
export class UserError extends Error {}

/** Turns text into embedding vectors. The real one runs a local model; tests use a fake. */
export type Embedder = {
  readonly model: string;
  isReady(): boolean;
  embedQuery(text: string): Promise<Float32Array>;
};

const LIMITS = { title: 200, content: 50_000, description: 500 };

/** The longest entry content (the interview answer limit is the same). */
export const ENTRY_CONTENT_MAX = LIMITS.content;

/** Tables every new workspace starts with. Empty: the owner fills them, nothing is invented. */
const STARTER_TABLES: { name: string; description: string }[] = [
  { name: "profile", description: "Who you are and what you do" },
  { name: "tones", description: "How you sound" },
  { name: "offers", description: "What you sell" },
];

type EntryRow = {
  id: string;
  table_id: string;
  title: string;
  content: string;
  version: number;
  updated_at: string;
  updated_by: string;
  file_path: string | null;
};

const now = () => new Date().toISOString();

/** Where kept documents are, inside the files folder. */
export const KNOWLEDGE_FOLDER = "Knowledge";

function toEntry(r: EntryRow, filesFolder: string): KbEntry {
  const name = r.file_path ? basename(r.file_path) : "";
  return {
    file: name && filesFolder && existsSync(join(filesFolder, KNOWLEDGE_FOLDER, name)) ? name : null,
    id: r.id,
    tableId: r.table_id,
    title: r.title,
    content: r.content,
    version: r.version,
    updatedAt: r.updated_at,
    updatedBy: r.updated_by,
  };
}

function cleanText(value: unknown, field: string, max: number, required = true): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (required && !text) throw new UserError(`${field} can't be empty.`);
  if (text.length > max) throw new UserError(`${field} is too long (max ${max.toLocaleString()} characters).`);
  return text;
}

export class KnowledgeStore {
  /** Called after any entry changes, so the embedding worker can pick it up. */
  onEntriesChanged: () => void = () => {};
  /** The owner's files folder; kept documents are looked for there. */
  filesFolder = "";

  constructor(private db: Db, private embedder: Embedder | null = null) {}

  setEmbedder(embedder: Embedder) {
    this.embedder = embedder;
  }

  private entryListeners: ((entryId: string) => void)[] = [];

  /** Calls `fn` with the entry id after an entry is saved, restored or deleted (used by the profile interview). */
  onEntryChange(fn: (entryId: string) => void) {
    this.entryListeners.push(fn);
  }

  /** Set while several saves belong together: listeners hear of them once they are stored. */
  private held: string[] | null = null;

  /** Several saves, all or nothing. */
  together(fn: () => void) {
    const held: string[] = [];
    this.held = held;
    try {
      tx(this.db, fn);
    } finally {
      this.held = null;
    }
    if (held.length) this.onEntriesChanged();
    for (const id of held) this.notifyEntry(id);
  }

  private notifyEntry(id: string) {
    for (const fn of this.entryListeners) {
      try {
        fn(id);
      } catch (err) {
        console.error("[knowledge] listener failed", err);
      }
    }
  }

  /** The id of the shared table with this name, recreated (with its starter description) if the owner deleted it. */
  ensureSharedTable(name: string): string {
    const found = this.db.prepare("SELECT id, kind FROM kb_tables WHERE name = ?").get(name) as { id: string; kind: string } | undefined;
    if (found) {
      if (found.kind !== "shared") throw new UserError(`A table named ${name} is used by an agent. Rename it in Knowledge first.`);
      return found.id;
    }
    const starter = STARTER_TABLES.find((t) => t.name === name);
    return this.insertTable(name, "shared", starter?.description ?? "");
  }

  /** Creates the starter tables on the very first run. */
  ensureStarterTables() {
    const done = this.db.prepare("SELECT value FROM meta WHERE key = 'starter_tables'").get();
    if (done) return;
    tx(this.db, () => {
      for (const t of STARTER_TABLES) {
        const exists = this.db.prepare("SELECT 1 FROM kb_tables WHERE name = ?").get(t.name);
        if (!exists) this.insertTable(t.name, "shared", t.description);
      }
      this.db.prepare("INSERT INTO meta (key, value) VALUES ('starter_tables', '1')").run();
    });
  }

  // ── Tables ──────────────────────────────────────────────────────────────

  listTables(): KbTable[] {
    const rows = this.db
      .prepare(
        `SELECT t.*, (SELECT count(*) FROM kb_entries e WHERE e.table_id = t.id AND e.deleted = 0) AS entry_count
         FROM kb_tables t
         ORDER BY t.kind DESC,
           CASE t.name WHEN 'profile' THEN 0 WHEN 'tones' THEN 1 WHEN 'offers' THEN 2 ELSE 3 END,
           t.name`,
      )
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      kind: r.kind as KbTableKind,
      description: String(r.description),
      entryCount: Number(r.entry_count),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  createTable(input: { name: string; kind: KbTableKind; description?: string }): KbTable {
    const name = toTableName(cleanText(input.name, "Table name", 60));
    if (!TABLE_NAME.test(name)) {
      throw new UserError("Use a name of 2–40 letters or numbers, for example \"video_script\".");
    }
    if (input.kind !== "shared" && input.kind !== "agent") throw new UserError("Choose shared or agent.");
    const description = cleanText(input.description ?? "", "Description", LIMITS.description, false);
    if (this.db.prepare("SELECT 1 FROM kb_tables WHERE name = ?").get(name)) {
      throw new UserError(`A table called "${name}" already exists.`);
    }
    const id = this.insertTable(name, input.kind, description);
    return this.listTables().find((t) => t.id === id)!;
  }

  private insertTable(name: string, kind: KbTableKind, description: string): string {
    const id = randomUUID();
    const at = now();
    this.db
      .prepare("INSERT INTO kb_tables (id, name, kind, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, name, kind, description, at, at);
    return id;
  }

  /** True when an agent's table (its slug) or any agent's current role card lists this table. */
  private usedByAgent(name: string): boolean {
    if (this.db.prepare("SELECT 1 FROM agents WHERE slug = ?").get(name)) return true;
    const rows = this.db
      .prepare("SELECT v.card FROM agents a JOIN agent_versions v ON v.agent_id = a.id AND v.version = a.version")
      .all() as { card: string }[];
    return rows.some((r) => (JSON.parse(r.card).knowledgeTables as string[] | undefined)?.includes(name));
  }

  /** Table ids for the given table names; unknown names are skipped. */
  tableIdsByName(names: string[]): string[] {
    const ids: string[] = [];
    for (const name of names) {
      const row = this.db.prepare("SELECT id FROM kb_tables WHERE name = ?").get(name) as { id: string } | undefined;
      if (row) ids.push(row.id);
    }
    return ids;
  }

  /** Only empty tables can be deleted, so knowledge is never lost by one click. */
  deleteTable(id: string) {
    const table = this.db.prepare("SELECT name FROM kb_tables WHERE id = ?").get(id) as { name: string } | undefined;
    if (!table) throw new UserError("That table no longer exists.");
    if (this.usedByAgent(table.name)) throw new UserError("An agent uses this table. Remove it from the agent first.");
    const live = this.db.prepare("SELECT count(*) AS n FROM kb_entries WHERE table_id = ? AND deleted = 0").get(id) as {
      n: number;
    };
    if (live.n > 0) throw new UserError(`"${table.name}" still has entries. Delete them first.`);
    this.db.prepare("DELETE FROM kb_tables WHERE id = ?").run(id);
  }

  // ── Entries ─────────────────────────────────────────────────────────────

  listEntries(tableId: string): KbEntry[] {
    const rows = this.db
      .prepare(
        `SELECT id, table_id, title, content, version, updated_at, updated_by, file_path
         FROM kb_entries WHERE table_id = ? AND deleted = 0 ORDER BY title COLLATE NOCASE`,
      )
      .all(tableId) as EntryRow[];
    return rows.map((r) => toEntry(r, this.filesFolder));
  }

  getEntry(id: string): KbEntry | null {
    const row = this.db
      .prepare(
        "SELECT id, table_id, title, content, version, updated_at, updated_by, file_path FROM kb_entries WHERE id = ? AND deleted = 0",
      )
      .get(id) as EntryRow | undefined;
    return row ? toEntry(row, this.filesFolder) : null;
  }

  /** `inTx` runs inside the same transaction once the entry id is known (used to link records atomically). */
  saveEntry(
    input: {
      id?: string;
      tableId: string;
      title: string;
      content: string;
      baseVersion?: number;
      reason?: string;
      by?: string;
      /** The kept document, relative to the files folder; left as it is when missing. */
      filePath?: string;
    },
    inTx?: (entryId: string) => void,
  ): KbEntry {
    const title = cleanText(input.title, "Title", LIMITS.title);
    const content = cleanText(input.content, "Content", LIMITS.content);
    const by = input.by ?? "you";
    const at = now();

    const saved = tx(this.db, () => {
      if (!this.db.prepare("SELECT 1 FROM kb_tables WHERE id = ?").get(input.tableId)) {
        throw new UserError("That table no longer exists.");
      }
      const rev = this.nextLocalRev();

      if (input.id) {
        const current = this.db
          .prepare("SELECT version, deleted FROM kb_entries WHERE id = ?")
          .get(input.id) as { version: number; deleted: number } | undefined;
        if (!current || current.deleted) throw new UserError("This entry was deleted.");
        if (input.baseVersion !== undefined && input.baseVersion !== current.version) {
          throw new UserError(
            `This entry changed while you were editing (now version ${current.version}). Close it, reopen it and try again.`,
          );
        }
        const version = current.version + 1;
        this.db
          .prepare(
            `UPDATE kb_entries SET table_id = ?, title = ?, content = ?, version = ?, updated_by = ?, updated_at = ?, local_rev = ?
             WHERE id = ?`,
          )
          .run(input.tableId, title, content, version, by, at, rev, input.id);
        if (input.filePath) this.db.prepare("UPDATE kb_entries SET file_path = ? WHERE id = ?").run(input.filePath, input.id);
        this.addHistory(input.id, version, title, content, false, by, input.reason ?? null, at);
        inTx?.(input.id);
        return input.id;
      }

      const id = randomUUID();
      this.db
        .prepare(
          `INSERT INTO kb_entries (id, table_id, title, content, version, updated_by, updated_at, created_at, local_rev)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`,
        )
        .run(id, input.tableId, title, content, by, at, at, rev);
      if (input.filePath) this.db.prepare("UPDATE kb_entries SET file_path = ? WHERE id = ?").run(input.filePath, id);
      this.addHistory(id, 1, title, content, false, by, input.reason ?? null, at);
      inTx?.(id);
      return id;
    });

    this.touchTable(input.tableId);
    if (this.held) this.held.push(saved);
    else {
      this.onEntriesChanged();
      this.notifyEntry(saved);
    }
    return this.getEntry(saved)!;
  }

  deleteEntry(id: string, by = "you") {
    tx(this.db, () => {
      const row = this.db
        .prepare("SELECT table_id, title, content, version FROM kb_entries WHERE id = ? AND deleted = 0")
        .get(id) as { table_id: string; title: string; content: string; version: number } | undefined;
      if (!row) throw new UserError("This entry was already deleted.");
      const version = row.version + 1;
      this.db
        .prepare("UPDATE kb_entries SET deleted = 1, version = ?, updated_by = ?, updated_at = ?, local_rev = ? WHERE id = ?")
        .run(version, by, now(), this.nextLocalRev(), id);
      this.addHistory(id, version, row.title, row.content, true, by, null, now());
    });
    this.notifyEntry(id);
  }

  /** The kept document of a live entry, relative to the files folder, or null. */
  filePath(entryId: string): string | null {
    const row = this.db.prepare("SELECT file_path FROM kb_entries WHERE id = ? AND deleted = 0").get(entryId) as { file_path: string | null } | undefined;
    return row?.file_path ?? null;
  }

  history(entryId: string): KbEntryVersion[] {
    const rows = this.db
      .prepare(
        `SELECT version, title, content, deleted, changed_by, reason, created_at
         FROM kb_entry_history WHERE entry_id = ? ORDER BY version DESC LIMIT 50`,
      )
      .all(entryId) as Record<string, unknown>[];
    return rows
      .filter((r) => !r.deleted)
      .map((r) => ({
        version: Number(r.version),
        title: String(r.title),
        content: String(r.content),
        changedBy: String(r.changed_by),
        reason: r.reason == null ? null : String(r.reason),
        createdAt: String(r.created_at),
      }));
  }

  /** Brings back an old version as a new version; history is never rewritten. */
  restore(entryId: string, version: number): KbEntry {
    const current = this.getEntry(entryId);
    if (!current) throw new UserError("This entry was deleted.");
    const old = this.db
      .prepare("SELECT title, content FROM kb_entry_history WHERE entry_id = ? AND version = ? AND deleted = 0")
      .get(entryId, version) as { title: string; content: string } | undefined;
    if (!old) throw new UserError(`Version ${version} wasn't found.`);
    return this.saveEntry({
      id: entryId,
      tableId: current.tableId,
      title: old.title,
      content: old.content,
      baseVersion: current.version,
      reason: `Restored version ${version}`,
    });
  }

  // ── Embeddings bookkeeping ──────────────────────────────────────────────

  /** Entries whose embedding is missing or out of date for the given model. */
  entriesNeedingEmbedding(model: string, limit = 16): { id: string; version: number; text: string }[] {
    const rows = this.db
      .prepare(
        `SELECT id, version, title, content FROM kb_entries
         WHERE deleted = 0 AND (embedding IS NULL OR embedding_version IS NOT version OR embedding_model IS NOT ?)
         ORDER BY updated_at DESC LIMIT ?`,
      )
      .all(model, limit) as { id: string; version: number; title: string; content: string }[];
    return rows.map((r) => ({ id: r.id, version: r.version, text: `${r.title}\n\n${r.content}` }));
  }

  countNeedingEmbedding(model: string): number {
    const row = this.db
      .prepare(
        `SELECT count(*) AS n FROM kb_entries
         WHERE deleted = 0 AND (embedding IS NULL OR embedding_version IS NOT version OR embedding_model IS NOT ?)`,
      )
      .get(model) as { n: number };
    return row.n;
  }

  /** Stores an embedding, unless the entry changed again while it was being computed. */
  storeEmbedding(id: string, version: number, model: string, vector: Float32Array) {
    const bytes = new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
    this.db
      .prepare(
        "UPDATE kb_entries SET embedding = ?, embedding_version = ?, embedding_model = ? WHERE id = ? AND version = ?",
      )
      .run(bytes, version, model, id, version);
  }

  /** Live entries of a table with their last change time, newest first (for suggestions). */
  recentEntries(tableId: string): { id: string; version: number; title: string; content: string; updatedAt: string }[] {
    const rows = this.db
      .prepare("SELECT id, version, title, content, updated_at FROM kb_entries WHERE table_id = ? AND deleted = 0 ORDER BY updated_at DESC, title")
      .all(tableId) as { id: string; version: number; title: string; content: string; updated_at: string }[];
    return rows.map((r) => ({ id: r.id, version: r.version, title: r.title, content: r.content, updatedAt: r.updated_at }));
  }

  /**
   * Meaning similarity of `query` to the given entries (only those embedded with the current model, by their stored vectors).
   * Null while the embedding model is not ready.
   */
  async similarity(query: string, entryIds: string[]): Promise<Map<string, number> | null> {
    if (!this.embedder?.isReady() || !entryIds.length) return null;
    let vector: Float32Array;
    try {
      vector = await this.embedder.embedQuery(query.trim().slice(0, 300));
    } catch (err) {
      console.error("[knowledge] query embedding failed", err);
      return null;
    }
    const rows = this.db
      .prepare(
        `SELECT id, embedding, embedding_model FROM kb_entries WHERE deleted = 0 AND id IN (${entryIds.map(() => "?").join(",")})`,
      )
      .all(...entryIds) as { id: string; embedding: Uint8Array | null; embedding_model: string | null }[];
    const out = new Map<string, number>();
    for (const r of rows) {
      if (r.embedding && r.embedding_model === this.embedder.model) out.set(r.id, cosine(vector, toVector(r.embedding)));
    }
    return out;
  }

  // ── Search ──────────────────────────────────────────────────────────────

  /**
   * Finds entries by meaning (embeddings) and by words, and blends both.
   * Works with words alone while the embedding model is still loading.
   * `tableIds` limits the search to those tables (agents only read their allowed tables); an empty list finds nothing.
   * `excludeIds` are left out before anything is scored: removing them afterwards would also lose the entries that
   * a very close excluded one pushed under the relative cut-off.
   */
  async search(query: string, limit = 10, tableIds?: string[], opts: { excludeIds?: string[] } = {}): Promise<SearchHit[]> {
    const q = query.trim().slice(0, 300);
    if (!q) return [];
    const words = tokenize(q);
    if (tableIds && tableIds.length === 0) return [];
    const filter = tableIds ? ` AND e.table_id IN (${tableIds.map(() => "?").join(",")})` : "";

    const excluded = new Set(opts.excludeIds);
    const all = this.db
      .prepare(
        `SELECT e.id, e.table_id, e.title, e.content, e.embedding, e.embedding_model, t.name AS table_name
         FROM kb_entries e JOIN kb_tables t ON t.id = e.table_id WHERE e.deleted = 0${filter}`,
      )
      .all(...(tableIds ?? [])) as {
      id: string;
      table_id: string;
      title: string;
      content: string;
      embedding: Uint8Array | null;
      embedding_model: string | null;
      table_name: string;
    }[];
    const rows = all.filter((r) => !excluded.has(r.id));

    let queryVector: Float32Array | null = null;
    if (this.embedder?.isReady()) {
      try {
        queryVector = await this.embedder.embedQuery(q);
      } catch (err) {
        console.error("[knowledge] query embedding failed", err);
      }
    }

    // Similarity to the query, for entries embedded with the current model.
    const sims = rows.map((r) =>
      queryVector && r.embedding && r.embedding_model === this.embedder?.model
        ? cosine(queryVector, toVector(r.embedding))
        : null,
    );
    const cutoff = meaningCutoff(sims);

    const hits: SearchHit[] = [];
    rows.forEach((r, i) => {
      const kw = keywordScore(words, r.title, r.content);
      const sim = sims[i];
      const byMeaning = sim !== null && sim >= cutoff;
      const byWords = kw > 0;
      if (!byMeaning && !byWords) return;
      hits.push({
        entryId: r.id,
        tableId: r.table_id,
        tableName: r.table_name,
        title: r.title,
        snippet: snippet(r.content, words),
        score: 0.7 * (byMeaning ? meaningScore(sim) : 0) + 0.3 * kw,
        matchedBy: byMeaning && byWords ? "both" : byMeaning ? "meaning" : "words",
      });
    });
    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  // ── Internals ───────────────────────────────────────────────────────────

  private nextLocalRev(): number {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'local_rev'").get() as { value: string } | undefined;
    const next = (row ? Number(row.value) : 0) + 1;
    this.db
      .prepare("INSERT INTO meta (key, value) VALUES ('local_rev', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(String(next));
    return next;
  }

  private addHistory(
    entryId: string,
    version: number,
    title: string,
    content: string,
    deleted: boolean,
    by: string,
    reason: string | null,
    at: string,
  ) {
    this.db
      .prepare(
        `INSERT INTO kb_entry_history (entry_id, version, title, content, deleted, changed_by, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(entryId, version, title, content, deleted ? 1 : 0, by, reason, at);
  }

  private touchTable(tableId: string) {
    this.db.prepare("UPDATE kb_tables SET updated_at = ? WHERE id = ?").run(now(), tableId);
  }
}

// ── Scoring helpers ───────────────────────────────────────────────────────

/**
 * multilingual-e5 squeezes similarities into a narrow band: unrelated text scores about
 * 0.70–0.78, a good match 0.82–0.90. A fixed cut-off lets near-misses through, so a result
 * counts as a meaning match only if it is close to the best match AND above a floor.
 * Tuned on real model output (see scripts/check-embeddings.mjs).
 */
const MEANING_FLOOR = 0.8;
const MEANING_MARGIN = 0.03;

export function meaningCutoff(sims: (number | null)[]): number {
  let best = -1;
  for (const s of sims) if (s !== null && s > best) best = s;
  return Math.max(MEANING_FLOOR, best - MEANING_MARGIN);
}

/** Maps cosine similarity from e5's band (0.75–0.95) onto 0–1 for ranking. */
export function meaningScore(sim: number | null): number {
  if (sim === null) return 0;
  return Math.min(1, Math.max(0, (sim - 0.75) / 0.2));
}

/** Cosine similarity of two normalised vectors. */
export function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

function toVector(bytes: Uint8Array): Float32Array {
  // Copy into an aligned buffer: SQLite blobs are not guaranteed to be 4-byte aligned.
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Float32Array(copy.buffer);
}

export function tokenize(text: string): string[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  return Array.from(new Set(words)).slice(0, 20);
}

/** Share of the query's words found in the entry, with a bonus for words in the title. */
export function keywordScore(words: string[], title: string, content: string): number {
  if (!words.length) return 0;
  const t = title.toLowerCase();
  const c = content.toLowerCase();
  let score = 0;
  for (const w of words) {
    if (t.includes(w)) score += 1;
    else if (c.includes(w)) score += 0.7;
  }
  return Math.min(1, score / words.length);
}

function snippet(content: string, words: string[]): string {
  const flat = content.replace(/\s+/g, " ").trim();
  const lower = flat.toLowerCase();
  let at = -1;
  for (const w of words) {
    at = lower.indexOf(w);
    if (at >= 0) break;
  }
  if (at < 0) return flat.slice(0, 160) + (flat.length > 160 ? "…" : "");
  const start = Math.max(0, at - 60);
  const end = Math.min(flat.length, at + 100);
  return (start > 0 ? "…" : "") + flat.slice(start, end) + (end < flat.length ? "…" : "");
}
