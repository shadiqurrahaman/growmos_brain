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
  // Inside another transaction this becomes a savepoint, so several saves can be made all-or-nothing.
  const nested = db.isTransaction;
  db.exec(nested ? "SAVEPOINT nested" : "BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec(nested ? "RELEASE nested" : "COMMIT");
    return result;
  } catch (err) {
    db.exec(nested ? "ROLLBACK TO nested; RELEASE nested" : "ROLLBACK");
    throw err;
  }
}

export const MIGRATIONS: string[] = [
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
  // 2: agents, chats, feedback suggestions
  `
  CREATE TABLE agents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    template TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    version INTEGER NOT NULL DEFAULT 1,
    default_chat_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- Every change to an agent adds a row; the current card is the row with agents.version.
  CREATE TABLE agent_versions (
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    name TEXT NOT NULL,
    card TEXT NOT NULL,
    changed_by TEXT NOT NULL,
    reason TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (agent_id, version)
  );

  CREATE TABLE chats (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX chats_agent_idx ON chats (agent_id, updated_at DESC);

  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    model TEXT,
    tokens_in INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    sources TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('streaming', 'ok', 'error', 'stopped')),
    error TEXT,
    created_at TEXT NOT NULL,
    seq INTEGER NOT NULL
  );
  CREATE INDEX messages_chat_idx ON messages (chat_id, seq);

  CREATE TABLE suggestions (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL,
    feedback TEXT NOT NULL,
    reason TEXT NOT NULL,
    base_version INTEGER NOT NULL,
    proposed_card TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    created_at TEXT NOT NULL,
    resolved_at TEXT
  );
  CREATE INDEX suggestions_agent_idx ON suggestions (agent_id, status, created_at DESC);
  `,
  // 3: master agent, plans, tasks, results, update log
  `
  ALTER TABLE agents ADD COLUMN kind TEXT NOT NULL DEFAULT 'agent';
  ALTER TABLE messages ADD COLUMN plan_id TEXT;

  CREATE TABLE plans (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL,
    summary TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    created_at TEXT NOT NULL,
    resolved_at TEXT
  );
  CREATE INDEX plans_status_idx ON plans (status, created_at DESC);

  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    brief TEXT NOT NULL,
    agent_id TEXT,
    suggested_agent TEXT,
    due_date TEXT,
    status TEXT NOT NULL CHECK (status IN ('draft', 'queued', 'working', 'review', 'done', 'needs_agent', 'failed', 'cancelled')),
    error TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    feedback TEXT,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX tasks_status_idx ON tasks (status, created_at);
  CREATE INDEX tasks_agent_idx ON tasks (agent_id, status);
  CREATE INDEX tasks_plan_idx ON tasks (plan_id, position);

  CREATE TABLE task_results (
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    content TEXT NOT NULL,
    model TEXT,
    tokens_in INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    feedback TEXT,
    complete INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    PRIMARY KEY (task_id, version)
  );

  CREATE TABLE task_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX task_events_task_idx ON task_events (task_id, id);
  CREATE INDEX task_events_recent_idx ON task_events (id DESC);
  `,
  // 4: one master agent only; its slug can never collide with an owner agent's table name
  `
  UPDATE agents SET slug = '_master' WHERE kind = 'master';
  CREATE UNIQUE INDEX agents_one_master ON agents (kind) WHERE kind = 'master';
  `,
  // 5: profile interview. The answer text lives only in the linked knowledge entry.
  `
  CREATE TABLE interview_answers (
    question_id TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK (status IN ('pending', 'answered', 'skipped')),
    entry_id TEXT,
    updated_at TEXT NOT NULL
  );
  `,
  // 6: plugins. State is computed from the linked agents; setup answer text lives only in the linked entry.
  `
  CREATE TABLE plugin_agents (
    plugin_id TEXT NOT NULL,
    agent_key TEXT NOT NULL,
    agent_id TEXT NOT NULL UNIQUE REFERENCES agents(id) ON DELETE CASCADE,
    plugin_version INTEGER NOT NULL,
    -- The agent version that holds the plugin's own card (NULL: the owner's card from the start).
    base_version INTEGER,
    created_at TEXT NOT NULL,
    PRIMARY KEY (plugin_id, agent_key)
  );

  CREATE TABLE plugin_answers (
    plugin_id TEXT NOT NULL,
    question_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'answered', 'skipped')),
    entry_id TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (plugin_id, question_id)
  );

  ALTER TABLE messages ADD COLUMN plugin_offer TEXT;
  `,
];

export function migrate(db: Db) {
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
