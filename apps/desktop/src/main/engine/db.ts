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
  // 7: outreach (mail accounts, leads, email drafts, do-not-contact, meetings) and agent tools (action cards, call history).
  // Passwords and tokens are never stored here.
  `
  CREATE TABLE mail_accounts (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    username TEXT,
    imap_host TEXT,
    imap_port INTEGER,
    smtp_host TEXT,
    smtp_port INTEGER,
    smtp_security TEXT,
    save_to_sent INTEGER NOT NULL DEFAULT 1,
    daily_limit INTEGER NOT NULL CHECK (daily_limit >= 0),
    is_default INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ok', 'error')),
    last_error TEXT,
    -- How the mailbox is signed in to: 'password', 'google' or 'microsoft'. The secret itself is in the SecretStore.
    auth TEXT NOT NULL DEFAULT 'password',
    sender_name TEXT NOT NULL DEFAULT '',
    -- Last time the inbox was read successfully.
    checked_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE leads (
    id TEXT PRIMARY KEY,
    account_id TEXT REFERENCES mail_accounts(id) ON DELETE SET NULL,
    email TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    company TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL,
    attachments TEXT NOT NULL DEFAULT '[]',
    send_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN
      ('scheduled', 'sending', 'sent', 'replied', 'meeting_booked', 'not_interested', 'failed', 'stopped')),
    subject TEXT,
    thread_key TEXT,
    last_message_id TEXT,
    followups_sent INTEGER NOT NULL DEFAULT 0,
    last_outbound_at TEXT,
    error TEXT,
    meeting_at TEXT,
    meeting_link TEXT,
    source_url TEXT,
    -- NULL: given by the owner; 1: checked; 0: unverified, cannot be emailed.
    email_verified INTEGER,
    -- Set when the address turned out not to accept mail: nothing more goes to this lead.
    bounced_at TEXT,
    -- The AI writer: why it gave up, how often it tried, when it may try again, and "write now" asked by the owner.
    write_error TEXT,
    write_tries INTEGER NOT NULL DEFAULT 0,
    write_after TEXT,
    write_asked INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (email, send_at)
  );
  CREATE INDEX leads_status_idx ON leads (status, send_at);
  CREATE INDEX leads_thread_idx ON leads (account_id, thread_key);

  CREATE TABLE lead_messages (
    id TEXT PRIMARY KEY,
    lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    account_id TEXT,
    draft_id TEXT,
    -- The conversation in that mailbox (Gmail thread, Outlook conversation); replies are matched on what was sent.
    thread_key TEXT,
    -- Who wrote a received email.
    from_email TEXT,
    direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
    kind TEXT NOT NULL,
    provider_message_id TEXT,
    message_id TEXT,
    subject TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    intent TEXT,
    summary TEXT,
    preferred_time TEXT,
    -- What is still to do with a received email: 'classify', then 'answer'. NULL = nothing.
    step TEXT,
    -- What storing a reply changed, so an automatic reply can be taken back.
    undo TEXT,
    tokens_in INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX lead_messages_lead_idx ON lead_messages (lead_id, created_at);
  CREATE INDEX lead_messages_header_idx ON lead_messages (message_id);
  CREATE INDEX lead_messages_sent_idx ON lead_messages (account_id, direction, created_at);
  -- One lead holds an email once (two lead rows of one address each keep their own); one draft is recorded once.
  CREATE UNIQUE INDEX lead_messages_provider_idx ON lead_messages (lead_id, provider_message_id) WHERE provider_message_id IS NOT NULL;
  CREATE UNIQUE INDEX lead_messages_draft_idx ON lead_messages (draft_id) WHERE draft_id IS NOT NULL;

  CREATE TABLE email_drafts (
    id TEXT PRIMARY KEY,
    lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('first', 'reply', 'followup', 'meeting')),
    to_email TEXT NOT NULL,
    to_name TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    attachments TEXT NOT NULL DEFAULT '[]',
    -- Size and time of each attached file when it was approved.
    attachment_stamp TEXT,
    account_id TEXT REFERENCES mail_accounts(id) ON DELETE SET NULL,
    -- The mailbox it was to go from, when that one was removed (the line above is emptied then).
    removed_account_id TEXT,
    revision INTEGER NOT NULL DEFAULT 1,
    approved_revision INTEGER,
    -- 1 while the text is the AI's and the owner has not changed it.
    by_ai INTEGER NOT NULL DEFAULT 0,
    -- Titles of the knowledge the AI used (JSON); NULL when the AI did not write it.
    sources TEXT,
    tokens_in INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
      ('pending', 'approved', 'sending', 'sent', 'skipped', 'cancelled', 'failed', 'unknown')),
    -- UTC. Changing it keeps the approval: the approved content is the same.
    send_at TEXT NOT NULL,
    message_id TEXT,
    -- The Message-ID of a try whose outcome was unknown: kept through edits, so it can still be found.
    unsure_message_id TEXT,
    incoming_message_id TEXT REFERENCES lead_messages(id) ON DELETE SET NULL,
    error TEXT,
    approved_at TEXT,
    attempted_at TEXT,
    sent_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    -- The booking or move this email belongs to; to_owner = 1 is the notice to the owner's own mailbox.
    meeting_change_id TEXT,
    to_owner INTEGER NOT NULL DEFAULT 0,
    -- Nothing can be queued or sent unless exactly this revision was approved.
    CHECK (status NOT IN ('approved', 'sending') OR (approved_revision IS NOT NULL AND approved_revision = revision))
  );
  CREATE INDEX email_drafts_status_idx ON email_drafts (status, send_at);
  CREATE INDEX email_drafts_lead_idx ON email_drafts (lead_id, created_at);
  -- One open email to a lead; notices to the owner don't count.
  CREATE UNIQUE INDEX email_drafts_one_open ON email_drafts (lead_id)
    WHERE status IN ('pending', 'approved', 'sending', 'failed', 'unknown') AND to_owner = 0;

  -- Replies known to belong to a lead that are not downloaded yet. Only matched emails are ever listed here.
  CREATE TABLE incoming_retry (
    account_id TEXT NOT NULL,
    provider_message_id TEXT NOT NULL,
    lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (account_id, provider_message_id)
  );

  CREATE TABLE do_not_contact (
    email TEXT NOT NULL,
    reason TEXT NOT NULL CHECK (reason IN ('not_interested', 'asked_to_stop', 'stopped', 'owner')),
    created_at TEXT NOT NULL,
    PRIMARY KEY (email, reason)
  );

  -- Booked meetings. "gone": deleted in the calendar.
  CREATE TABLE meetings (
    id TEXT PRIMARY KEY,
    lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'gone')),
    start_at TEXT NOT NULL,
    end_at TEXT NOT NULL,
    link TEXT NOT NULL DEFAULT '',
    -- The mailbox whose calendar holds the event; both NULL without a calendar.
    account_id TEXT,
    event_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX meetings_lead_idx ON meetings (lead_id, start_at);

  -- One booking or move, from proposal to done: the meeting's history.
  CREATE TABLE meeting_changes (
    id TEXT PRIMARY KEY,
    lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    meeting_id TEXT,
    kind TEXT NOT NULL CHECK (kind IN ('book', 'move')),
    status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected')),
    revision INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL,
    start_at TEXT NOT NULL,
    end_at TEXT NOT NULL,
    old_start TEXT,
    old_end TEXT,
    calendar_id TEXT,
    -- Our own id for the calendar event, stored before the call.
    event_ref TEXT NOT NULL,
    event_link TEXT NOT NULL DEFAULT '',
    account_id TEXT NOT NULL,
    account_email TEXT NOT NULL,
    sender_name TEXT NOT NULL DEFAULT '',
    to_email TEXT NOT NULL,
    to_name TEXT NOT NULL DEFAULT '',
    typed_link TEXT NOT NULL DEFAULT '',
    link_expected INTEGER NOT NULL DEFAULT 0,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    notice_subject TEXT NOT NULL,
    notice_body TEXT NOT NULL,
    clash INTEGER NOT NULL DEFAULT 0,
    note TEXT,
    options TEXT NOT NULL DEFAULT '[]',
    -- Row of their newest message at the approval: one stored later takes the email to them back.
    seen_message INTEGER NOT NULL DEFAULT 0,
    incoming_message_id TEXT,
    cal_state TEXT NOT NULL DEFAULT 'none' CHECK (cal_state IN ('none', 'todo', 'doing', 'done', 'failed', 'unknown')),
    attempted INTEGER NOT NULL DEFAULT 0,
    event_id TEXT,
    error TEXT,
    lead_draft_id TEXT,
    notice_draft_id TEXT,
    decided_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX meeting_changes_lead_idx ON meeting_changes (lead_id, created_at);
  CREATE UNIQUE INDEX meeting_changes_one_proposal ON meeting_changes (lead_id) WHERE status = 'proposed';
  CREATE UNIQUE INDEX meeting_changes_one_under_way ON meeting_changes (lead_id) WHERE status = 'approved' AND lead_draft_id IS NULL;

  CREATE TABLE action_cards (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    chat_id TEXT,
    message_id TEXT,
    task_id TEXT,
    tool TEXT NOT NULL,
    plan TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'done', 'failed', 'rejected')),
    result TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX action_cards_status_idx ON action_cards (status, created_at);
  CREATE INDEX action_cards_chat_idx ON action_cards (chat_id, created_at);
  CREATE INDEX action_cards_task_idx ON action_cards (task_id);

  CREATE TABLE agent_tool_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    chat_id TEXT,
    message_id TEXT,
    task_id TEXT,
    tool TEXT NOT NULL,
    input TEXT NOT NULL,
    result TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX agent_tool_calls_agent_idx ON agent_tool_calls (agent_id, id);

  -- Lead finder: searches and what they found. Nothing here is a lead until the owner picks it.
  CREATE TABLE lead_searches (
    id TEXT PRIMARY KEY,
    who TEXT NOT NULL,
    place TEXT NOT NULL,
    wishes TEXT NOT NULL DEFAULT '',
    wanted INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('running', 'done', 'stopped', 'failed')),
    step TEXT NOT NULL DEFAULT '',
    error TEXT,
    ai_calls INTEGER NOT NULL DEFAULT 0,
    tokens_in INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    pages INTEGER NOT NULL DEFAULT 0,
    seen INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    finished_at TEXT
  );
  CREATE UNIQUE INDEX lead_searches_one_running ON lead_searches (status) WHERE status = 'running';

  CREATE TABLE lead_candidates (
    id TEXT PRIMARY KEY,
    search_id TEXT NOT NULL REFERENCES lead_searches(id) ON DELETE CASCADE,
    company TEXT NOT NULL,
    website TEXT NOT NULL,
    site TEXT NOT NULL,
    source_url TEXT NOT NULL,
    contact TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    general INTEGER NOT NULL DEFAULT 0,
    proof_url TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '',
    -- Where the website led, when that was another domain.
    led_to TEXT NOT NULL DEFAULT '',
    -- 0 = the mail domain couldn't be checked yet.
    mail_checked INTEGER NOT NULL DEFAULT 1,
    state TEXT NOT NULL CHECK (state IN ('ready', 'no_email', 'domain_bad', 'already_lead', 'blocked', 'duplicate', 'added', 'dismissed')),
    note TEXT NOT NULL DEFAULT '',
    lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL
  );
  CREATE INDEX lead_candidates_search_idx ON lead_candidates (search_id);
  CREATE INDEX lead_candidates_email_idx ON lead_candidates (email);

  -- Tools the owner turned off for an agent (the role card is not touched).
  CREATE TABLE agent_tools_off (
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    tool TEXT NOT NULL,
    PRIMARY KEY (agent_id, tool)
  );
  `,
  // 8: undo for dismissed results. What the result was before; empty when it was found as dismissed.
  `
  ALTER TABLE lead_candidates ADD COLUMN was TEXT NOT NULL DEFAULT '';
  `,
  // 9: uploaded documents. The kept copy an entry was taken from, relative to the files folder.
  `
  ALTER TABLE kb_entries ADD COLUMN file_path TEXT;
  `,
  // 10: Outreach email templates. `write_template` is the text a lead's first email was asked with, as it was then.
  `
  CREATE TABLE email_templates (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  ALTER TABLE leads ADD COLUMN write_template TEXT;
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
