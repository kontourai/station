/**
 * #5865 (the Side chats preview): what a saved fork is to its source, as a
 * column of its row rather than a field read out of its snapshot. A fork's
 * snapshot is one document that can be damaged on its own; the cap on side
 * chats, the marker, and a side chat's listing must not depend on it.
 *
 * `relation` is `'side-chat'` for a side chat and NULL for an ordinary fork.
 * No CHECK constraint: SQLite cannot widen one without a table rebuild, and
 * only the event store writes the column. A development home that saved a side
 * chat before this column existed is not migrated (nothing has shipped): that
 * row reads as an ordinary fork.
 */
export function ensureConversationForkContextRelationColumn(db: {
  prepare(sql: string): { all(): unknown[] };
  exec(sql: string): void;
}): void {
  const hasColumn = () =>
    (
      db
        .prepare('PRAGMA table_info(orchestration_conversation_fork_context)')
        .all() as Array<{ name?: unknown }>
    ).some((column) => column?.name === 'relation');
  if (!hasColumn()) {
    try {
      db.exec(
        'ALTER TABLE orchestration_conversation_fork_context ADD COLUMN relation TEXT',
      );
    } catch (error) {
      // Two EventStore instances can race the additive upgrade; only the
      // already-landed column makes that benign.
      if (!hasColumn()) throw error;
    }
  }
  // A side chat is listed under its source by reading these rows, not by an
  // event on the source's stream, so the source id is looked up directly.
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_fork_context_source
       ON orchestration_conversation_fork_context(source_conversation_id)`,
  );
}
