import type { SqliteDatabase } from './sqlite-database.js';

/** Private native identities never become credentials or public Session ids. */
export interface NativeSessionOwnership {
  assertMutable(sessionId: string): void;
  /**
   * Ties the Session to the engine's own conversation. `resumeCursor` is what
   * resumes that conversation: it is stored with the tie, so a hard stop right
   * after never leaves a chat tied to a conversation nobody can find again.
   */
  claim(
    identityKey: string,
    sessionId: string,
    allowProfileRebind: boolean,
    resumeCursor: unknown,
  ): void;
  retired(sessionId: string): void;
}

export const NATIVE_SESSION_OWNERSHIP_MIGRATION = `
CREATE TABLE IF NOT EXISTS orchestration_native_session_owners (
  identity_key TEXT NOT NULL PRIMARY KEY,
  owner_session_id TEXT NOT NULL,
  pending_session_id TEXT
);
CREATE TABLE IF NOT EXISTS orchestration_native_session_bindings (
  session_id TEXT NOT NULL PRIMARY KEY,
  identity_key TEXT NOT NULL,
  retired INTEGER NOT NULL DEFAULT 0,
  resume_cursor TEXT
);
CREATE INDEX IF NOT EXISTS idx_native_session_binding_identity
  ON orchestration_native_session_bindings(identity_key);
`;

/** Ties stored before Station kept what resumes them with them. */
export function ensureNativeSessionBindingCursorColumn(
  db: SqliteDatabase,
): void {
  const hasColumn = () =>
    (
      db
        .prepare('PRAGMA table_info(orchestration_native_session_bindings)')
        .all() as Array<{ name: string }>
    ).some(({ name }) => name === 'resume_cursor');
  if (hasColumn()) return;
  try {
    db.exec(
      'ALTER TABLE orchestration_native_session_bindings ADD COLUMN resume_cursor TEXT',
    );
  } catch (error) {
    // Another process on this home added it first.
    if (!hasColumn()) throw error;
  }
}
