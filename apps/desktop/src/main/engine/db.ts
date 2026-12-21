import { DatabaseSync } from "node:sqlite";

/**
 * The local database: one SQLite file in the app's data folder.
 * Uses Node's built-in SQLite, so there is no native module to rebuild for Electron.
 */
export type Db = DatabaseSync;

export function openDb(file: string): Db {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
  migrate(db);
  return db;
}

/** Runs `fn` in a transaction: everything commits together or nothing does. */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

const MIGRATIONS: string[] = [
  // 1: knowledge base
  `
  CREATE TABLE kb_tables (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('shared', 'agent')),
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE kb_entries (
    id TEXT PRIMARY KEY,
    table_id TEXT NOT NULL REFERENCES kb_tables(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    deleted INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    -- Embedding of title + content, as little-endian float32. NULL until computed.
    embedding BLOB,
    -- The entry version the embedding was made from; stale when it differs from version.
    embedding_version INTEGER,
    embedding_model TEXT,
    -- Local change counter, used later to send only changed entries to the server.
    local_rev INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX kb_entries_table_idx ON kb_entries (table_id, deleted);

  CREATE TABLE kb_entry_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    changed_by TEXT NOT NULL,
    reason TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX kb_entry_history_entry_idx ON kb_entry_history (entry_id, version DESC);

  CREATE TABLE meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
];

function migrate(db: Db) {
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
  const row = db.prepare("SELECT version FROM schema_version").get() as { version: number } | undefined;
  let current = row?.version ?? 0;
  if (!row) db.prepare("INSERT INTO schema_version (version) VALUES (0)").run();

  while (current < MIGRATIONS.length) {
    const next = current + 1;
    tx(db, () => {
      db.exec(MIGRATIONS[current]);
      db.prepare("UPDATE schema_version SET version = ?").run(next);
    });
    current = next;
  }
}
