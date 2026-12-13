import type { DatabaseSync } from 'node:sqlite';
import { CHAT_APPS_MIGRATION } from './025-chat-apps.js';

const LEGACY_APP_CONSTRAINT = "CHECK (app IN ('discord','slack'))";

/** Run under ChatAppStore's migration transaction. Registry admission owns app ids. */
export function widenChatChannelAdapterTables(db: DatabaseSync): void {
  const legacy = db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE type='table' AND name='chat_identity_links'",
    )
    .get()?.sql;
  if (typeof legacy !== 'string' || !legacy.includes(LEGACY_APP_CONSTRAINT))
    return;

  db.exec(`
    CREATE TABLE chat_identity_links_next (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      app TEXT NOT NULL CHECK (length(app) BETWEEN 1 AND 129),
      external_user_id TEXT NOT NULL,
      record TEXT NOT NULL CHECK (json_valid(record))
    ) STRICT;
    CREATE TABLE chat_channel_bindings_next (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      app TEXT NOT NULL CHECK (length(app) BETWEEN 1 AND 129),
      workspace_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      record TEXT NOT NULL CHECK (json_valid(record))
    ) STRICT;
    CREATE TABLE chat_app_kill_switches_next (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      app TEXT NOT NULL CHECK (length(app) BETWEEN 1 AND 129),
      record TEXT NOT NULL CHECK (json_valid(record))
    ) STRICT;

    INSERT INTO chat_identity_links_next (sequence, app, external_user_id, record)
      SELECT sequence, app, external_user_id, record FROM chat_identity_links;
    INSERT INTO chat_channel_bindings_next (sequence, app, workspace_id, channel_id, thread_id, record)
      SELECT sequence, app, workspace_id, channel_id, thread_id, record FROM chat_channel_bindings;
    INSERT INTO chat_app_kill_switches_next (sequence, app, record)
      SELECT sequence, app, record FROM chat_app_kill_switches;

    DROP TABLE chat_identity_links;
    DROP TABLE chat_channel_bindings;
    DROP TABLE chat_app_kill_switches;

    ALTER TABLE chat_identity_links_next RENAME TO chat_identity_links;
    ALTER TABLE chat_channel_bindings_next RENAME TO chat_channel_bindings;
    ALTER TABLE chat_app_kill_switches_next RENAME TO chat_app_kill_switches;
  `);
  // Reinstall the original lookup indexes and append-only triggers.
  db.exec(CHAT_APPS_MIGRATION);
}
